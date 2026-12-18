/* global describe, it, before */
/* eslint-disable prefer-arrow-callback, capitalized-comments, unicorn/no-await-expression-member */

// Copying a program into another object with program.ProgramCopyTo(id): the
// WebUI edits a copy of a program (ProgramCopyTo() without an ID) and copies
// it back into the program when it is saved (see RestoreProgram() in
// /www/rega/esp/programs.fn). The target has to be a program: up to
// R1.00.0388.0287 any other object was taken as a program as well, so that
// ReGaHss crashed for e.g. the enumeration of the programs or a device, did
// not answer any more for a room and returned true for a system variable,
// which it treated as a program.

const {
    regaLabel,
    initTest,
    cleanupTest,
    requireRegaVersion
} = require('../lib/helper.js');
const {
    exec, createSysvars, createProgram, set, increment
} = require('../lib/script-helpers.js');

require('should');

// the first device, its first channel and the first data point of that channel
const device = 'dom.GetObject(ID_DEVICES).GetAt(0)';
const channel = `dom.GetObject(${device}).Channels().GetAt(0)`;
const datapoint = `dom.GetObject(${channel}).DPs().GetAt(0)`;

// objects which are no program: the expression selecting the object and a
// description of the object (of the script object t), which must not change
const targets = {
    'the enumeration of the programs': ['ID_PROGRAMS', 't.Name() # "|" # t.TypeName() # "|" # t.EnumUsedIDs()'],
    'the enumeration of the system variables': ['ID_SYSTEM_VARIABLES', 't.Name() # "|" # t.TypeName() # "|" # t.EnumUsedIDs()'],
    'a room': ['dom.GetObject(ID_ROOMS).GetAt(0)', 't.Name() # "|" # t.TypeName() # "|" # t.EnumUsedIDs()'],
    'a device': [device, 't.Name() # "|" # t.TypeName() # "|" # t.Address() # "|" # t.Channels().EnumUsedIDs()'],
    'a channel': [channel, 't.Name() # "|" # t.TypeName() # "|" # t.Address() # "|" # t.DPs().EnumUsedIDs()'],
    'a data point': [datapoint, 't.Name() # "|" # t.TypeName() # "|" # t.ValueType()'],
    'a system variable': ['dom.GetObject("CT Var").ID()', 't.Name() # "|" # t.TypeName() # "|" # t.ValueType() # "|" # t.Value()']
};

// name, type and number of single conditions of the first rule of a program
const program = id => exec(`object p = dom.GetObject(${id}); Write(p.Name() # "|" # p.TypeName() # "|" # p.Rule().RuleCondition(0).CndSingleCount());`);

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    describe('copying a program into another object (ProgramCopyTo)', function () {
        // added in ReGaHss R1.00.0388.0288
        before(function () {
            requireRegaVersion(this, 'R1.00.0388.0288');
        });

        initTest({sim: false});

        describe('ProgramCopyTo(id)', function () {
            let source = 0;
            let copy = 0;
            let target = 0;

            const copyTo = id => exec(`Write(dom.GetObject(${copy}).ProgramCopyTo(${id}));`);

            it('should create a program, another program and the copy of the first one', async function () {
                this.timeout(30_000);
                await createSysvars({'CT Var': 'number', 'CT Count': 'number'});
                await set('CT Var', 42);
                source = await createProgram({
                    name: 'CT Source',
                    rules: [{
                        conditions: [[{
                            sysvar: 'CT Var', compare: '<', value: 10, trigger: 'change'
                        }]],
                        destinations: [increment('CT Count')]
                    }]
                });
                target = await createProgram({
                    name: 'CT Target',
                    rules: [{
                        conditions: [[{sysvar: 'CT Var', value: 1, trigger: 'update'}, {sysvar: 'CT Var', value: 2, trigger: 'update'}]],
                        destinations: [increment('CT Count')]
                    }]
                });
                // (like the WebUI: the copy of the program which is edited)
                copy = Number(await exec(`object c = dom.GetObject(${source}).ProgramCopyTo(); c.ProgramCopyID(${source}); Write(c.ID());`));
                copy.should.be.above(0);
                (await program(copy)).should.equal('CT Source|PROGRAM|1');
            });

            it('should copy the program into another program', async function () {
                (await program(target)).should.equal('CT Target|PROGRAM|2');
                (await copyTo(target)).should.equal('true');
                // (the copy takes the name of the copied program as well)
                (await program(target)).should.equal('CT Source|PROGRAM|1');
            });

            it('should copy the program into itself', async function () {
                (await copyTo(copy)).should.equal('true');
                (await program(copy)).should.equal('CT Source|PROGRAM|1');
            });

            it('should not copy the program into an object which does not exist', async function () {
                (await exec('object o = dom.GetObject(65534); if (!o) { Write("none"); }')).should.equal('none');
                (await copyTo('ID_ERROR')).should.equal('false');
                (await copyTo(65_534)).should.equal('false');
            });

            for (const [name, [selector, text]] of Object.entries(targets)) {
                it('should not copy the program into ' + name, async function () {
                    const state = `object t = dom.GetObject(${selector}); Write(${text});`;
                    const unchanged = await exec(state);
                    unchanged.should.not.equal('');
                    (await copyTo(selector)).should.equal('false');
                    (await exec(state)).should.equal(unchanged);
                    (await program(copy)).should.equal('CT Source|PROGRAM|1');
                });
            }

            it('should copy the program back into the program it was copied from', async function () {
                (await copyTo(source)).should.equal('true');
                (await exec(`dom.DeleteObject(${copy}); object p = dom.GetObject(${source}); p.ProgramCopyID(ID_ERROR); p.ProgramUpdate(); Write(p.ID());`)).should.equal(String(source));
                (await program(source)).should.equal('CT Source|PROGRAM|1');
            });
        });

        cleanupTest();
    });
});
