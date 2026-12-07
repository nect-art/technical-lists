import {promises as fs} from 'fs';
import { parse } from 'csv-parse';
import { parse as parseSync } from 'csv-parse/sync';
import { stringify } from 'csv-stringify';
import { checkCAS, checkEC, removeBrackets } from './utils';
import { finished } from 'stream/promises';

const unidentifiedSubstances: string[] = [];

const isEchaCasEmpty = (cas: string) => {
  return cas === '' || cas === '-';
}

const treatEchaCas = (cas: string) => {
  return cas
    .trim()
    .split('\n').flatMap((cas) => cas.split('/'))
    .flatMap((cas) => cas.split(';'))
    .flatMap((cas) => cas.split(','))
    .flatMap((cas) => cas.split('/r'))
    .map(removeBrackets)
    .map((cas) => cas.replace(/ /g, ''))
    .map((cas) => cas.replace(/\([a-zA-Z]+\)/g, ''));
}

const treatCircCas = (cas: string) => {
  return cas
    .split('\n')
    .flatMap((cas) => cas.split('/'))
    .flatMap((cas) => cas.split(','))
    .flatMap((cas) => cas.split('/r'))
    .map(removeBrackets)
    .map((cas) => cas.replace(/ /g, ''))
    .map((cas) => cas.replace(/\([a-zA-Z]+\)/g, ''))
    .filter((cas) => cas !== '');
}

const treatEdListCas = (cas: string) => {
  return cas
    .replace(/^-$/, '')
    .split(',')
    .flatMap((cas) => cas.trim());
}

const treatRestrictedIfraCas = (cas: string) => {
  return cas
    .replace(/e.g.: /, '')
    .replace(/\(mixed isomers\)/, '')
    .replace(/Restriction and Specification of.*?: /g, '')
    .replace(/(Prohibition|Specification) of.*?: /g, '')
    .replace('Not applicable.', '')
    .split(' ')
    .flatMap((cas) => cas.split('/'))
    .flatMap((cas) => cas.split(','))
    .flatMap((cas) => cas.split('/r'))
    .map(removeBrackets)
    .map((cas) => cas.replace(/\([a-zA-Z]+\)/g, ''))
    .filter((cas) => cas !== '');
}

export const treatCorapCas = (cas: string) => {
  return [cas.replace(/^-/, '')];
}

// In the CoRAP export, columns 0 to 12 describe one evaluation and repeat on
// every timeline row. Only the row of the conclusion (or withdrawal) fills
// "Hazard class" (16) and "Outcome (Hazard)" (17), one hazard per line.
const corapEvaluationKey = (record: string[]) => JSON.stringify(record.slice(0, 13));
const CORAP_DISMISSED_OUTCOME = /^SEV concluded that the hazard is unlikely|^No \(Hazard not supported/;

// Hazards that each evaluation concluded are unlikely or not supported.
// Inconclusive and confirmed hazards are kept.
const readCorapDismissedConcerns = async (filepath: string) => {
  const records: string[][] = parseSync(await fs.readFile(filepath, 'utf8'), { from_line: 2, bom: true });
  const dismissed = new Map<string, Set<string>>();
  for (const record of records) {
    const hazards = record[16].split('\n');
    const outcomes = record[17].split('\n');
    hazards.forEach((hazard, i) => {
      if (outcomes[i]?.match(CORAP_DISMISSED_OUTCOME)) {
        const key = corapEvaluationKey(record);
        dismissed.set(key, (dismissed.get(key) ?? new Set()).add(hazard));
      }
    });
  }
  return dismissed;
}


type TreatOptions = {
  delimiter?: string,
  fromLine?: number,
  ecIndex?: number,
  hideErrors?: boolean
  treatEc?: (ec: string) => string[]
  addToUnidentifiedSubstances?: boolean
  isEcEmpty?: (ec: string) => boolean
}

let nonEmptyName: string = '';
let nonEmptyCas: string = '';
const treatDirtyCSV = async (
  filepath: string,
  nameIndex: number,
  casIndex: number,
  headers: string[],
  orderRecord: (nonEmptyName: string, newCas: string, record: string[], newEc: string) => (string[]),
  treatCas: (cas:string) => string[],
  isCasEmpty: (cas: string) => boolean = (cas) => cas === '',
  options: TreatOptions = {}
) => {
  const delimiter = options.delimiter ?? ',';
  const fromLine = options.fromLine ?? 2;
  const ecIndex = options.ecIndex;
  const hideErrors = options.hideErrors ?? false;
  const treatEc = options.treatEc;
  const addToUnidentifiedSubstances = options.addToUnidentifiedSubstances ?? true;
  const isEcEmpty = options.isEcEmpty ?? ((ec) => ec === '');

  const content = await fs.readFile(filepath, 'utf8');
  const records = parse(content, {
    delimiter,
    from_line: fromLine,
    bom: true
  });

  let treatedCsv: string[][] = [];
  treatedCsv.push(headers);

  records.on('data', (record) => {
    // nonEmptyName = record[nameIndex] ? record[nameIndex] : nonEmptyName;
    // const cas = record[casIndex] ? record[casIndex] : nonEmptyCas;
    // nonEmptyCas = cas;
    const nonEmptyName = record[nameIndex];
    const cas = record[casIndex];
    const casIsEmpty = isCasEmpty(cas);

    let unlinedEc: string[] = [];
    let ec: string = '';
    let ecIsEmpty = true;
    if (ecIndex) {
      ec = record[ecIndex];
      if (!isEcEmpty!(ec)) {
        ecIsEmpty = false;
      }
      unlinedEc = treatEc ? treatEc(ec!) : treatCas(ec!);
    } else {
      unlinedEc = [''];
    }

    if (casIsEmpty && ecIsEmpty) {
      if (addToUnidentifiedSubstances) {
        unidentifiedSubstances.push(nonEmptyName);
      }
      return;
    }
      
    const unlinedCas = treatCas(cas);
    unlinedCas.forEach((newCas: string) => {
      const checkCasResult = checkCAS(newCas);
      const newCasIsEmpty = isCasEmpty(newCas);
      if (checkCasResult !== true && !newCasIsEmpty) {
        console.error('Problem with CAS: ', record);
      }
      unlinedEc.forEach((newEc: string) => {
        let newEcIsEmpty = true;
        let checkEcResult = true as string | true;
        if (ecIndex) {
          if (!isEcEmpty!(newEc)) {
            newEcIsEmpty = false;
          }
          checkEcResult = checkEC(newEc);
        }
        if (checkEcResult !== true && !newEcIsEmpty) {
          console.error('Problem with EC: ', record);
        }
        treatedCsv.push(orderRecord(nonEmptyName, newCasIsEmpty ? '' : newCas, record, newEcIsEmpty ? '' : newEc));
      });
    });
  });

  records.on('end', () => {
    console.info(`${filepath} successfully processed`);
    stringify(treatedCsv, {
      delimiter: ','
    }, async(err, output) => {
      if (err) {
        console.error(err);
      } else {
        const filename = filepath.split('/').slice(-1)[0];
        const filenameWithoutExtension = filename.split('.').slice(0, -1).join('.');
        await fs.writeFile('./treated/' + filenameWithoutExtension + '-treated.csv', output, 'utf8');
      }
    });
  });
  await finished(records);
}

const main = async () => {
  await treatDirtyCSV('./sources/eu-annex-ii.csv', 0, 2, ['Name', 'CAS', 'EC'], (name, newCas, _, newEc) => {
    return [name, newCas, newEc];
  }, treatEchaCas, isEchaCasEmpty, {
    delimiter: '\t',
    fromLine: 12,
    ecIndex: 1,
    isEcEmpty: isEchaCasEmpty,
    addToUnidentifiedSubstances: false
  });
  await treatDirtyCSV('./sources/eu-annex-iii.csv', 0, 2, ['Name', 'CAS', 'EC'], (name, newCas, _, newEc) => {
    return [name, newCas, newEc];
  }, treatEchaCas, isEchaCasEmpty, {
    delimiter: '\t',
    fromLine: 12,
    ecIndex: 1,
    isEcEmpty: isEchaCasEmpty,
    addToUnidentifiedSubstances: false
  });

  // CLP
  await treatDirtyCSV('./sources/clp.csv', 3, 5, ['Name', 'CAS', 'Classification', 'EC'], (name, newCas, record, newEc) => {
    return [name, newCas, record[6], newEc];
  }, treatEchaCas, isEchaCasEmpty, {
    fromLine: 7,
    ecIndex: 4,
    isEcEmpty: isEchaCasEmpty,
    treatEc: (ec: string) => treatEchaCas(ec).flatMap((ec) => ec.replace(/^_$|^—$/, ''))
  }); 

  await treatDirtyCSV('./sources/circ.csv', 1, 0, ['Name', 'CAS', 'Standard'], (name, newCas, record) => {
    // TODO
    if (!['1', '2A', '2B', '3', ''].includes(record[2])) {
      console.error(`Invalid CIRC standard ${record[2]} for ${name}`);
    }
    return [name, newCas, record[2]];
  }, treatCircCas);

  await treatDirtyCSV('./sources/restricted-ifra.csv', 1, 0, ['Name', 'CAS', 'Type', 'Amendment'], (name, newCas, record) => {
    return [name, newCas, record[2],record[4]];
  }, treatRestrictedIfraCas, (cas) => cas === '',
    {
      addToUnidentifiedSubstances: false
    });

  // REACH
  const corapDismissedConcerns = await readCorapDismissedConcerns('./sources/reach-corap.csv');
  await treatDirtyCSV('./sources/reach-corap.csv', 0, 3, ['Name', 'CAS', 'Concern', 'Status', 'EC'], (name, newCas, record, newEc) => {
    const dismissed = corapDismissedConcerns.get(corapEvaluationKey(record)) ?? new Set();
    const concern = record[8]
      .split('\n')
      .filter((concern) => concern !== '-' && !dismissed.has(concern))
      .join('; ');
    return [name, newCas, concern, record[4], newEc];
  }, treatEchaCas, isEchaCasEmpty, {
    ecIndex: 2,
    isEcEmpty: isEchaCasEmpty,
  });
  await treatDirtyCSV('./sources/reach-svhc-intentions-until-outcome.csv', 0, 3, ['Name', 'CAS', 'Concern', 'Status', 'EC'], (name, newCas, record, newEc) => {
    return [name, newCas, record[13], record[6], newEc];
  }, treatEchaCas, isEchaCasEmpty, {
    delimiter: '\t',
    fromLine: 27,
    ecIndex: 2,
    isEcEmpty: isEchaCasEmpty,
  });

  await treatDirtyCSV('./sources/endocrinian-disruptor-eu.csv', 0, 3, ['Name', 'CAS', 'Status', 'Outcome', 'Stage', 'EC'], (name, newCas, record, newEc) => {
    return [name, newCas, record[9], record[8].split('\n').join('; '), record[4], newEc];
  }, treatEchaCas, isEchaCasEmpty, {
    ecIndex: 2,
    isEcEmpty: isEchaCasEmpty,
  });

  for (let i = 2; i <= 4; i++) {
    await treatDirtyCSV(`./sources/endocrinian-disruptor-eu-${i}.csv`, 1, 2, ['Name', 'CAS', 'Health effect', 'Environmental effect', 'EC'], (name, newCas, record, newEc) => {
      return [name, newCas, record[4], record[5], newEc];
    }, treatEdListCas, (cas) => cas === '', {
      delimiter: ',',
      fromLine: 2,
      ecIndex: 3,
    });
  }
  await treatDirtyCSV('./sources/endocrinian-disruptor-deduct.csv', 5, 2, ['Name', 'CAS'], (name, newCas) => {
    return [name, newCas];
  }, (cas) => [cas.replace(/^CAS:/, '')], (cas) => cas === '', {
    delimiter: '\t',
  });

  // Autoclassified
  await treatDirtyCSV('./sources/ifra-iofi-lm.csv', 1, 4, ['Name', 'CAS'], (name, newCas) => {
    return [name, newCas];
  }, (cas) => [cas]);
  
  console.log(unidentifiedSubstances);
}

main();
