import {
  processFile,
  CAS,
  Matter,
  addName,
  shouldBeIncluded,
  isPE,
  isCMR,
} from './utils';
import { CustomSet } from './set';
import { promises as fs } from 'fs';
import { stringify } from 'csv-stringify';

const corapSubstances = [
  { cas: '104-76-7', risk: null },
  { cas: '103-09-3', risk: null },
  { cas: '32388-55-9', risk: ['Repr. 1B'] },
  { cas: '98-85-1', risk: ['Carc. 2'] },
  { cas: '100-52-7', risk: ['Repr. 1B'] },
  { cas: '71-36-3', risk: null },
  { cas: '7681-57-4', risk: null },
  { cas: '105-59-9', risk: null },
  { cas: '118-60-5', risk: ['ED Env'] },
  { cas: '97-63-2', risk: null },
  { cas: '123-51-3', risk: ['Repr. 1B'] },
  { cas: '78-83-1', risk: ['Repr. 1B'] },
  { cas: '1843-05-06', risk: ['Repr. 1B'] },
  { cas: '119-40-0', risk: null },
  { cas: '109-60-4', risk: ['Repr. 1B'] },
  { cas: '38083-17-9', risk: ['ED Env 1'] },
  { cas: '868-77-9', risk: null },
  { cas: '2835-95-2', risk: ['Muta. 2'] },
  { cas: '581-27-5', risk: null },
  { cas: '55-55-0', risk: ['Muta. 2'] },
];

const allMatters: CustomSet<Matter> = new CustomSet((a: Matter, b: Matter) => {
  return a.equals(b);
});

const main = async () => {

  // CREATE LIST OF SUBSTANCES
  await processFile('./sources/ifra.csv', (record) => {
    const [cas, name, ncs] = record;
    const matter = new Matter(name);
    matter.cas = new CAS(cas);
    matter.inIfraTransparencyList = true;
    if (ncs.trim() !== '') {
      matter.ncs = ncs.trim();
    }
    allMatters.add(matter);
  });

  await processFile('./treated/restricted-ifra-treated.csv', (record) => {
    const [name, cas, type, amendment] = record;
    const newMatter: Matter = new Matter(name);
    newMatter.cas = new CAS(cas);
    newMatter.setIfraStandardType(type);
    newMatter.ifraAmendment = amendment;
    const iterator = allMatters.values();
    let found = false;
    while (true) {
      const matter = iterator.next();
      if (matter.done) {
        break;
      }
      if (matter.value.equals(newMatter)) {
        found = true;
        matter.value.merge(newMatter);
      }
    }
    if (!found) {
      allMatters.add(newMatter);
    }
  });

  await processFile('./treated/eu-annex-iii-treated.csv', (record) => {
    const [name, cas] = record;
    const newMatter: Matter = new Matter(name);
    newMatter.cas = new CAS(cas);
    const iterator = allMatters.values();
    let found = false;
    while (true) {
      const matter = iterator.next();
      if (matter.done) {
        break;
      }
      if (matter.value.equals(newMatter)) {
        found = true;
        matter.value.merge(newMatter);
      }
    }
    if (!found) {
      allMatters.add(newMatter);
    }
  });

  // COSMETIC REGULATION
  // Substances prohibited by Annex II are left out of compiled.csv. They are
  // flagged at the end, so that the flag also reaches substances added by the
  // lists processed below.
  const annexIiCas: CAS[] = [];
  await processFile('./treated/eu-annex-ii-treated.csv', (record) => {
    if (record[1] !== '') {
      annexIiCas.push(new CAS(record[1]));
    }
  });

  await processFile('./treated/clp-treated.csv', (record) => {
    const cas = new CAS(record[1]);
    const name = record[0].trim();
    const newMatter: Matter = new Matter(name);
    newMatter.cas = cas;
    const iterator = allMatters.values();
    let found = false;
    while (true) {
      const matter = iterator.next();
      if (matter.done) {
        break;
      }
      if (matter.value.cas?.equals(cas)) {
        found = true;
        matter.value.euClpClassification = record[2];
        addName(name, matter.value);
      }
    }

    if (!found) {
      allMatters.add(newMatter);
    }
  });


  await processFile('./treated/circ-treated.csv', (record) => {
    const cas = new CAS(record[1]);
    const name = record[0].trim();
    const newMatter: Matter = new Matter(name);
    const standard = record[2] ? record[2].trim() : '';
    const iterator = allMatters.values();
    let found = false;
    while (true) {
      const matter = iterator.next();
      if (matter.done) {
        break;
      }
      if (matter.value.cas?.equals(cas) && standard !== '') {
        found = true;
        matter.value.circ = standard;
        addName(name, matter.value);
      }
    }
    if (!found) {
      allMatters.add(newMatter);
    }
  });

  await processFile('./treated/endocrinian-disruptor-eu-treated.csv', (record) => {
    // Flag ongoing assessments, assessments closed without an outcome (e.g.
    // withdrawn), and human health or inconclusive outcomes. Outcomes that are
    // environment-only or "Conclusive data - no ED" don't count.
    const [, , status, outcome] = record;
    if (status !== 'Ongoing' && outcome !== '-' && outcome.match(/human health|inconclusive/i) === null) {
      return;
    }
    const name = record[0];
    const cas = new CAS(record[1]);
    const newMatter: Matter = new Matter(name);
    const iterator = allMatters.values();
    let found = false;
    while (true) {
      const matter = iterator.next();
      if (matter.done) {
        break;
      }
      if (matter.value.cas?.equals(cas)) {
        found = true;
        matter.value.euEndocrinianDisruptor = true;
      }
    }

    if (!found) {
      allMatters.add(newMatter);
    }
  });

  for (let i = 2; i <= 4; i++) {
  await processFile(`./treated/endocrinian-disruptor-eu-${i}-treated.csv`, (record) => {
    const cas = new CAS(record[1]);
    const healthEffect = record[2];
    if (healthEffect !== 'Yes') {
      return;
    }
    const iterator = allMatters.values();
    while (true) {
      const matter = iterator.next();
      if (matter.done) {
        break;
      }
      if (matter.value.cas?.equals(cas)) {
        matter.value.euEndocrinianDisruptor = true;
      }
    }
  });
  }

  await processFile('./treated/endocrinian-disruptor-deduct-treated.csv', (record) => {
    const cas = new CAS(record[1]);
    const iterator = allMatters.values();
    while (true) {
      const matter = iterator.next();
      if (matter.done) {
        break;
      }
      if (matter.value.cas?.equals(cas)) {
        matter.value.deductEndocrinianDisruptor = true;
      }
    }
  });

  // REACH
  const unreviewedCorapMatters = new Set<Matter>();
  await processFile('./treated/reach-corap-treated.csv', (record) => {
    const cas = new CAS(record[1]);
    const iterator = allMatters.values();
    while (true) {
      const matter = iterator.next();
      if (matter.done) {
        break;
      }
      if (matter.value.cas?.equals(cas)) {
        matter.value.euCorapConcern = record[2];
        const matterReviewed = corapSubstances.find((substance) => substance.cas === cas.toString());
        if (matterReviewed) {
          if (matterReviewed.risk === null) {
            matter.value.euCorapConcern = '';
          } else {
            matter.value.euCorapConcern = `"${matterReviewed.risk.join('"')}`;
          }
        } else {
          unreviewedCorapMatters.add(matter.value);
        }
      }
    }
  });

  await processFile('./treated/reach-svhc-intentions-until-outcome-treated.csv', (record) => {
    /*if (record[3].match(/not identified|withdrawn/i) !== null) {
      return;
    }*/
    const cas = new CAS(record[1]);
    const iterator = allMatters.values();
    while (true) {
      const matter = iterator.next();
      if (matter.done) {
        break;
      }
      if (matter.value.cas?.equals(cas)) {
          matter.value.reachIntentionConcern = [matter.value.reachIntentionConcern, record[2]]
            .filter((concern) => concern !== '')
            .join('; ');
      }
    }
  });

  // Autoclassified
  await processFile('./treated/ifra-iofi-lm-treated.csv', (record) => {
    const cas = new CAS(record[1]);
    const iterator = allMatters.values();
    while (true) {
      const matter = iterator.next();
      if (matter.done) {
        break;
      }
      if (matter.value.cas?.equals(cas)) {
        matter.value.ifraAutoclassified = true;
      }
    }
  });

  const compiledCsv = [];
  compiledCsv.push([
    'Name',
    'Other names',
    'CAS',
    'CMR',
    'PE',
    'NCS',
  ]);
  allMatters.forEach((matter) => {
    matter.forbiddenInEU = annexIiCas.some((cas) => matter.cas?.equals(cas));
    const matterIsCMR = isCMR(matter);
    const matterIsPE = isPE(matter);
    // Substances added by the other lists are only used for cross-referencing.
    // IFRA prohibitions and restrictions are left out, specifications stay.
    if (
      (matterIsPE || matterIsCMR)
      && matter.inIfraTransparencyList
      && !matter.forbiddenInEU
      && !matter.ifraProhibited
      && !matter.ifraRestricted
    ) {
      if (unreviewedCorapMatters.has(matter)) {
        const withoutCorap = Object.assign(new Matter(matter.name), matter, { euCorapConcern: undefined });
        if (!isCMR(withoutCorap) && !isPE(withoutCorap)) {
          console.warn(`CAS ${matter.cas?.toString()} not reviewed!`);
        }
      }
      compiledCsv.push([
        matter.name,
        // CLP names list synonyms separated by ";", which spreadsheet imports
        // can take for a column separator
        matter.otherNames
          .flatMap((name) => name.split(';'))
          .map((name) => name.trim())
          .join(' / '),
        matter.cas ? matter.cas.toString() : '',
        matterIsCMR ? 'yes' : '',
        matterIsPE ? 'yes' : '',
        matter.ncs ? 'yes' : '',
      ]);
    }
  });
  stringify(compiledCsv, {
    delimiter: ','
  }, (err, output) => {
    if (err) {
      console.error(err);
    } else {
      fs.writeFile('./compiled.csv', output, 'utf8');
    }
  });
}

main();
