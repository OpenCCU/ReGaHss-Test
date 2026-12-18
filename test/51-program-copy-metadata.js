/* global describe, step, after */
/* eslint-disable prefer-arrow-callback, capitalized-comments, unicorn/no-await-expression-member */

// Meta data of a program and of its parts (rules, conditions, single
// conditions, destinations, single destinations) when the program is copied
// with ProgramCopyTo(): the WebUI edits a copy of a program
// (ProgramCopyTo() without an ID) and copies it back into the program when it
// is saved (ProgramCopyTo(id), see RestoreProgram() in
// /www/rega/esp/programs.fn). The WebUI keeps the time of the last save in the
// meta data "webuiLastSaved" of the program and the notes of the program
// editor in the meta data "webuiProgramNote" of a rule, a single condition or
// a single destination, which it writes into the copy only. Both copies have
// to take the meta data over, also when a part was moved to another parent
// (CndMoveSingle(), DestMoveSingle()), and the meta data has to be kept in
// the saved DOM.
// see https://github.com/OpenCCU/OpenCCU-Base/pull/480

const {
    regaLabel,
    ReGaInstance,
    requireRegaVersion
} = require('../lib/helper.js');
const {programScript} = require('../lib/program-builder.js');

require('should');

// destination script incrementing a counter (number system variable)
const increment = name => ({script: `object c = dom.GetObject("${name}"); c.State(c.Value() + 1);`});

// a note with characters the WebUI may store (quotes, backslashes, also one
// followed by "n", markup, ISO-8859-1 umlauts, line breaks), and the string
// literal of a ReGa script for a text
const specialNote = 'Zeile 1 "quoted" \'single\' \\back\\ <b>&amp;</b> %41 äöüß\nZeile 2 C:\\new\n\nEnde';
const literal = text => '"' + text.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('\n', '\\n') + '"';

/**
 * Returns a script writing the meta data of a program and of all its parts,
 * one line per object with meta data: the place of the object in the program
 * (P: the program, R<n>: rule n, C<n>: condition n of the rule, S<n>: single
 * condition n of the condition, D: the destination of the rule, D<n>: single
 * destination n of the destination), "=" and its properties with their
 * values ("{property:value}", in the order of EnumMetaData()). Backslashes
 * in values are written as "\\" and line breaks as "\n", so that a line break
 * differs from a backslash followed by "n".
 *
 * @param {string} program - script expression of the program object
 * @returns {string} the script
 */
function metaScript(program) {
    return `
object prg = ${program};
object o;
string sPlace;
string sLine;
string sProp;
string sVal;
object r = prg.Rule();
object c;
object d;
string cid;
string sid;
integer n = 0;
integer i;
integer k;
string sObjects = "P:" # prg.ID();
while (r) {
  sObjects = sObjects # "\\tR" # n # ":" # r.ID();
  i = 0;
  foreach (cid, r.RuleConditions().EnumIDs()) {
    c = dom.GetObject(cid);
    sObjects = sObjects # "\\tR" # n # "C" # i # ":" # cid;
    k = 0;
    foreach (sid, c.CndSingleConditions().EnumIDs()) {
      sObjects = sObjects # "\\tR" # n # "C" # i # "S" # k # ":" # sid;
      k = k + 1;
    }
    i = i + 1;
  }
  d = r.RuleDestination();
  sObjects = sObjects # "\\tR" # n # "D:" # d.ID();
  k = 0;
  foreach (sid, d.DestSingleDestinations().EnumIDs()) {
    sObjects = sObjects # "\\tR" # n # "D" # k # ":" # sid;
    k = k + 1;
  }
  n = n + 1;
  r = r.RuleSubRule();
}
foreach (sPlace, sObjects) {
  o = dom.GetObject(sPlace.StrValueByIndex(":", 1).ToInteger());
  sLine = "";
  foreach (sProp, o.EnumMetaData()) {
    sVal = o.MetaData(sProp);
    sLine = sLine # "{" # sProp # ":" # sVal.Replace("\\\\", "\\\\\\\\").Replace("\\n", "\\\\n") # "}";
  }
  if (sLine != "") { Write(sPlace.StrValueByIndex(":", 0) # "=" # sLine # "\\n"); }
}
`;
}

/**
 * Returns the expected output of metaScript().
 *
 * @param {Object<string, Object<string, string>>} meta - {place: {property: value}}
 * @returns {string}
 */
function expectedMeta(meta) {
    // (in the order of metaScript(): the program, then each rule with its
    // conditions and their single conditions, its destination and its single
    // destinations; e.g. R1C0S1 as [R1, C0, S1], R2D as [R2, D])
    const kinds = {
        R: 0, C: 1, S: 2, D: 3
    };
    const order = place => {
        if (place === 'P') {
            return [-1];
        }

        return [...place.matchAll(/([RCSD])(\d*)/g)].map(([, kind, index]) => (kinds[kind] * 100) + (index === '' ? -1 : Number(index)));
    };

    const compare = (a, b) => {
        const [x, y] = [order(a), order(b)];
        for (let i = 0; i < Math.max(x.length, y.length); i++) {
            const [u, v] = [x[i] ?? -1000, y[i] ?? -1000];
            if (u !== v) {
                return u - v;
            }
        }

        return 0;
    };

    return Object.entries(meta)
        .toSorted(([a], [b]) => compare(a, b))
        .map(([place, properties]) => place + '=' + Object.entries(properties)
            // (EnumMetaData() lists the properties sorted by name)
            .toSorted(([a], [b]) => (a < b ? -1 : 1))
            .map(([property, value]) => '{' + property + ':' + value.replaceAll('\\', '\\\\').replaceAll('\n', '\\n') + '}')
            .join(''))
        .join('\n') + '\n';
}

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    let instance = null;
    let program = 0;
    let copy = 0;
    const exec = async script => (await instance.exec(script)).output;
    const meta = id => exec(metaScript(`dom.GetObject(${id})`));
    const start = async () => {
        await instance.start({testFile: __filename});
        await instance.ready();
        await instance.waitFor(/ReGa entering normal operation/);
    };

    // the parts of the program by their place (see metaScript())
    const part = (id, place) => {
        const match = /^R(\d)(?:C(\d)(?:S(\d))?|D(\d)?)?$/.exec(place);
        let expression = `dom.GetObject(${id}).Rule()`;
        for (let n = 0; n < Number(match[1]); n++) {
            expression += '.RuleSubRule()';
        }

        if (match[2] !== undefined) {
            expression += `.RuleCondition(${match[2]})`;
            if (match[3] !== undefined) {
                expression += `.CndSingleCondition(${match[3]})`;
            }
        } else if (place.includes('D')) {
            expression += '.RuleDestination()';
            if (match[4] !== undefined) {
                expression += `.DestSingleDestination(${match[4]})`;
            }
        }

        return expression;
    };

    // meta data of the program as the WebUI writes it: the time of the last
    // save and a note for each rule, single condition and single destination;
    // the conditions and destinations get a property as well
    const initial = {
        P: {webuiLastSaved: '1797603046'},
        R0: {webuiProgramNote: specialNote},
        R0C0: {other: 'condition 0'},
        R0C0S0: {webuiProgramNote: 'A'},
        R0C0S1: {webuiProgramNote: 'B', other: 'second property'},
        R0D: {other: 'destination 0'},
        R0D0: {webuiProgramNote: 'Then1'},
        R0D1: {webuiProgramNote: 'Then2'},
        R1: {webuiProgramNote: 'else if'},
        R1C0S0: {webuiProgramNote: 'C'},
        R1D0: {webuiProgramNote: 'ElseIf'},
        R2: {webuiProgramNote: 'else'},
        R2D0: {webuiProgramNote: 'Else'}
    };

    // after the changes of the meta data in the copy: the program got another
    // time of the last save, R1 another note, R0C0S0 lost its note and R1D0
    // got another property
    const edited = {
        ...initial,
        P: {webuiLastSaved: '1797603100'},
        R1: {webuiProgramNote: 'changed'},
        R1D0: {webuiProgramNote: 'ElseIf', added: 'in the copy'}
    };
    delete edited.R0C0S0;

    // after moving parts in the copy as well: R0C0S1 into the condition of R1
    // and R0D1 behind R2D0
    const moved = {...edited, R1C0S1: edited.R0C0S1, R2D1: edited.R0D1};
    delete moved.R0C0S1;
    delete moved.R0D1;

    // meta data the copy has at the end (moved only if the ReGaHss under test
    // can move parts)
    let expected = edited;

    describe('init', function () {
        step('should start ReGaHss [' + regaLabel + ']', async function () {
            this.timeout(60_000);
            instance = new ReGaInstance({name: 'program-copy-metadata'});
            await start();
        });

        step('should create a program with meta data on the program and its parts', async function () {
            this.timeout(30_000);
            await exec(`
object list = dom.GetObject(ID_SYSTEM_VARIABLES);
object sv;
string name;
foreach (name, "MD A\\tMD B\\tMD C") {
  sv = dom.CreateObject(OT_VARDP, name);
  list.Add(sv.ID());
  sv.ValueType(ivtBinary);
  sv.ValueSubType(istBool);
  sv.State(false);
}
foreach (name, "MD Then1\\tMD Then2\\tMD ElseIf\\tMD Else") {
  sv = dom.CreateObject(OT_VARDP, name);
  list.Add(sv.ID());
  sv.ValueType(ivtFloat);
  sv.ValueSubType(istGeneric);
  sv.ValueMin(0);
  sv.ValueMax(1000);
  sv.State(0);
}
dom.RTUpdate(0);
`);
            // (inactive: only its structure is tested)
            program = Number(await exec(programScript({
                name: 'MD Program',
                active: false,
                rules: [
                    {
                        conditions: [[{sysvar: 'MD A', value: true, trigger: 'update'}, {sysvar: 'MD B', value: true, trigger: 'update'}]],
                        destinations: [increment('MD Then1'), increment('MD Then2')]
                    },
                    {conditions: [[{sysvar: 'MD C', value: true, trigger: 'update'}]], destinations: [increment('MD ElseIf')]},
                    {destinations: [increment('MD Else')]}
                ]
            })));
            program.should.be.above(0);
            const lines = [];
            for (const [place, properties] of Object.entries(initial)) {
                const object = place === 'P' ? `dom.GetObject(${program})` : part(program, place);
                for (const [property, value] of Object.entries(properties)) {
                    lines.push(`Write(${object}.AddMetaData(${literal(property)}, ${literal(value)}));`);
                }
            }

            (await exec(lines.join('\n'))).should.equal('true'.repeat(lines.length));
            (await meta(program)).should.equal(expectedMeta(initial));
        });
    });

    describe('ProgramCopyTo()', function () {
        step('should take the meta data of the program and its parts into the copy', async function () {
            this.timeout(30_000);
            // (like the WebUI: the copy of the program which is edited)
            copy = Number(await exec(`object c = dom.GetObject(${program}).ProgramCopyTo(); c.ProgramCopyID(${program}); Write(c.ID());`));
            copy.should.be.above(0);
            // (the parts of the copy are new objects)
            (await exec(`Write(${part(copy, 'R0C0S0')}.ID() != ${part(program, 'R0C0S0')}.ID());`)).should.equal('true');
            (await exec(`Write(${part(copy, 'R2D0')}.ID() != ${part(program, 'R2D0')}.ID());`)).should.equal('true');
            (await meta(copy)).should.equal(expectedMeta(initial));
        });

        step('should keep the meta data of the program when the meta data of the copy is changed', async function () {
            this.timeout(30_000);
            (await exec(`
object r0 = dom.GetObject(${copy}).Rule();
object r1 = r0.RuleSubRule();
Write(dom.GetObject(${copy}).MetaData("webuiLastSaved", "1797603100"));
Write(r1.MetaData("webuiProgramNote", "changed"));
Write(r0.RuleCondition(0).CndSingleCondition(0).RemoveMetaData("webuiProgramNote"));
Write(r1.RuleDestination().DestSingleDestination(0).AddMetaData("added", "in the copy"));
`)).should.equal('truetruetruetrue');
            (await meta(copy)).should.equal(expectedMeta(edited));
            (await meta(program)).should.equal(expectedMeta(initial));
        });

        step('should keep the meta data of parts moved in the copy', async function () {
            // (CndMoveSingle() and DestMoveSingle() were added in ReGaHss
            // R1.00.0388.0273, see test/31-program-move.js)
            requireRegaVersion(this, 'R1.00.0388.0273');
            this.timeout(30_000);
            (await exec(`
object r0 = dom.GetObject(${copy}).Rule();
object r1 = r0.RuleSubRule();
object r2 = r1.RuleSubRule();
Write(r1.RuleCondition(0).CndMoveSingle(r0.RuleCondition(0).CndSingleCondition(1)));
Write(r2.RuleDestination().DestMoveSingle(r0.RuleDestination().DestSingleDestination(1)));
`)).should.equal('truetrue');
            expected = moved;
            (await meta(copy)).should.equal(expectedMeta(moved));
            (await meta(program)).should.equal(expectedMeta(initial));
        });
    });

    describe('ProgramCopyTo(id)', function () {
        step('should take the meta data of the copy and its parts into the program', async function () {
            this.timeout(30_000);
            // (like the WebUI when the program is saved: RestoreProgram())
            (await exec(`
object c = dom.GetObject(${copy});
object p = dom.GetObject(${program});
Write(c.ProgramCopyTo(p.ID()));
dom.DeleteObject(c.ID());
p.ProgramCopyID(ID_ERROR);
p.ProgramUpdate();
`)).should.equal('true');
            (await meta(program)).should.equal(expectedMeta(expected));
        });
    });

    describe('saved DOM', function () {
        step('should keep the meta data after a restart', async function () {
            this.timeout(60_000);
            await exec('system.Save();');
            await instance.stop();
            instance.copyRegadom = false;
            await start();
            (await meta(program)).should.equal(expectedMeta(expected));
        });
    });

    describe('cleanup', function () {
        step('should still run ReGaHss [' + regaLabel + ']', function () {
            instance.running.should.be.true('ReGaHss is not running anymore, last log lines:\n' + instance.tail(20));
        });
    });

    after(async function () {
        this.timeout(30_000);
        if (instance) {
            await instance.stop();
        }
    });
});
