/* global describe, it, before */
/* eslint-disable prefer-arrow-callback, capitalized-comments, max-nested-callbacks, unicorn/no-await-expression-member */

// Groups of programs and system variables (ID_GROUPINGS): like the rooms and
// functions, a group is an enumeration (OT_ENUM of the type etGrouping) in the
// collection ID_GROUPINGS (etGroupings), e.g. to show the programs and system
// variables of a group together in the WebUI. A group only takes programs and
// system variables, an object can be in several groups and empty groups are
// kept. A deleted program or system variable is removed from all groups, the
// copy of a program is in the groups of the program, and the groups are saved
// with the other objects of ReGaHss.
// see https://github.com/OpenCCU/OpenCCU/issues/4836

const {
    regaLabel,
    initTest,
    cleanupTest,
    requireRegaVersion
} = require('../lib/helper.js');
const {
    exec, createSysvars, createProgram
} = require('../lib/script-helpers.js');

require('should');

// creates a group, returns its ID
async function createGroup(name) {
    const output = await exec(`
object g = dom.CreateObject(OT_ENUM, ${JSON.stringify(name)});
g.EnumType(etGrouping);
if (dom.GetObject(ID_GROUPINGS).Add(g)) { Write(g.ID()); }`);
    Number(output).should.be.above(0, 'group ' + name + ' not created: ' + output);
    return Number(output);
}

// the IDs of the members of an object (sorted)
async function members(id) {
    const output = await exec(`Write(dom.GetObject(${id}).EnumUsedIDs());`);
    return output.split('\t').filter(Boolean).map(Number).toSorted((a, b) => a - b);
}

const add = async (group, id) => exec(`Write(dom.GetObject(${group}).Add(${id}));`);

// a program with a condition on a system variable
const program = name => createProgram({
    name,
    rules: [{conditions: [[{sysvar: 'GR Var', value: 1, trigger: 'update'}]], destinations: [{sysvar: 'GR Var 2', value: 2}]}]
});

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    // (the IDs of the objects created for the test of the restart)
    const saved = {};

    describe('groups of programs and system variables', function () {
        initTest({sim: false});

        describe('ID_GROUPINGS', function () {
            // added in ReGaHss R1.00.0388.0283
            before(function () {
                requireRegaVersion(this, 'R1.00.0388.0283');
            });

            let groupA;
            let groupB;
            let variable;
            let prg;

            it('should provide the collection of the groups', async function () {
                (await exec('object c = dom.GetObject(ID_GROUPINGS); Write(c.ID() # "|" # c.EnumType() # "|" # c.Count() # "|" # etGroupings # "|" # etGrouping);'))
                    .should.equal('251|42|0|42|43');
            });

            it('should create empty groups', async function () {
                groupA = await createGroup('GR A');
                groupB = await createGroup('GR B');
                (await exec(`Write(dom.GetObject(ID_GROUPINGS).Count() # "|" # dom.GetObject(${groupA}).EnumType() # "|" # dom.GetObject(${groupA}).Count());`))
                    .should.equal('2|43|0');
            });

            it('should add programs and system variables, also to several groups', async function () {
                await createSysvars({'GR Var': 'number', 'GR Var 2': 'number'});
                variable = Number(await exec('Write(dom.GetObject("GR Var").ID());'));
                prg = await program('GR Prg');
                (await add(groupA, prg)).should.equal('true');
                (await add(groupA, variable)).should.equal('true');
                (await add(groupB, prg)).should.equal('true');
                (await add(groupB, variable)).should.equal('true');
                // (each object only once)
                (await add(groupA, prg)).should.equal('true');
                (await members(groupA)).should.deepEqual([variable, prg].toSorted((a, b) => a - b));
                (await members(groupB)).should.deepEqual([variable, prg].toSorted((a, b) => a - b));
            });

            it('should not add other objects to a group', async function () {
                // (a room, a variable not in ID_SYSTEM_VARIABLES and the collection of the groups)
                const output = await exec(`
object room = dom.CreateObject(OT_ENUM, "GR Room");
room.EnumType(etRoom);
dom.GetObject(ID_ROOMS).Add(room);
object loose = dom.CreateObject(OT_VARDP, "GR Loose");
object g = dom.GetObject(${groupA});
Write(g.Add(room.ID()) # "|" # g.Add(loose.ID()) # "|" # g.Add(ID_GROUPINGS) # "|" # dom.GetObject(ID_GROUPINGS).Add(room.ID()) # "|" # g.Count());
dom.GetObject(ID_ROOMS).Remove(room.ID());
dom.DeleteObject(room.ID());
dom.DeleteObject(loose.ID());`);
                output.should.equal('false|false|false|false|2');
            });

            it('should keep the names of the groups unique', async function () {
                (await exec(`object g = dom.GetObject(${groupB}); string s; g.Name("GR A", &s, ID_GROUPINGS); Write(s);`))
                    .should.not.equal('GR A');
                await exec(`dom.GetObject(${groupB}).Name("GR B");`);
            });

            it('should remove a deleted program and system variable from all groups', async function () {
                await exec(`dom.DeleteObject(${prg});`);
                (await members(groupA)).should.deepEqual([variable]);
                (await members(groupB)).should.deepEqual([variable]);
                await exec(`dom.DeleteObject(${variable});`);
                (await members(groupA)).should.deepEqual([]);
                (await members(groupB)).should.deepEqual([]);
                // (the groups are kept empty)
                (await exec('Write(dom.GetObject(ID_GROUPINGS).Count());')).should.equal('2');
            });

            it('should put the copy of a program into the groups of the program', async function () {
                await createSysvars({'GR Var': 'number'});
                const original = await program('GR Copied');
                await add(groupA, original);
                await add(groupB, original);
                // (as the WebUI copies a program: a copy, which becomes a program of its own)
                const copy = Number(await exec(`object c = dom.GetObject(${original}).ProgramCopyTo(); c.ProgramCopyID(ID_ERROR); Write(c.ID());`));
                copy.should.be.above(0);
                (await members(groupA)).should.deepEqual([original, copy].toSorted((a, b) => a - b));
                (await members(groupB)).should.deepEqual([original, copy].toSorted((a, b) => a - b));
                saved.groupA = groupA;
                saved.groupB = groupB;
                saved.original = original;
                saved.copy = copy;
            });

            it('should not change the groups of a program the copy is written back to', async function () {
                // (as the program editor of the WebUI: the edited copy is written back to the program and deleted)
                // (the program written back to has a group of its own, which the copied program is not in)
                const other = await program('GR Other');
                const groupOther = await createGroup('GR Other Group');
                await add(groupOther, other);
                const copy = Number(await exec(`object c = dom.GetObject(${saved.original}).ProgramCopyTo(); Write(c.ID());`));
                (await members(groupA)).should.containEql(copy);
                await exec(`object c = dom.GetObject(${copy}); c.ProgramCopyTo(${other}); dom.DeleteObject(${copy});`);
                (await members(groupA)).should.deepEqual([saved.original, saved.copy].toSorted((a, b) => a - b));
                (await members(groupB)).should.deepEqual([saved.original, saved.copy].toSorted((a, b) => a - b));
                // (the program written back to keeps its own group and does not get the groups of the copied program)
                (await members(groupOther)).should.deepEqual([other]);
                await exec(`dom.DeleteObject(${other}); dom.DeleteObject(${groupOther});`);
            });

            it('should keep the members of a deleted group', async function () {
                const groupC = await createGroup('GR C');
                await add(groupC, saved.original);
                await exec(`dom.DeleteObject(${groupC});`);
                (await exec(`Write(dom.GetObject(ID_GROUPINGS).Count() # "|" # dom.GetObject(${saved.original}).Name());`)).should.equal('2|GR Copied');
            });

            it('should not change the rooms and functions', async function () {
                (await exec('Write(dom.GetObject(ID_ROOMS).EnumType() # "|" # dom.GetObject(ID_FUNCTIONS).EnumType());')).should.equal('1|3');
                await exec('system.Save();');
            });
        });

        cleanupTest();
    });

    describe('groups after a restart of ReGaHss', function () {
        // (the homematic.regadom saved by the previous ReGaHss is kept)
        initTest({sim: false, nocopy: true});

        describe('ID_GROUPINGS', function () {
            // added in ReGaHss R1.00.0388.0283
            before(function () {
                requireRegaVersion(this, 'R1.00.0388.0283');
                if (!saved.groupA) {
                    this.skip();
                }
            });

            it('should keep the groups and their members', async function () {
                (await exec(`Write(dom.GetObject(ID_GROUPINGS).Count() # "|" # dom.GetObject(${saved.groupA}).Name() # "|" # dom.GetObject(${saved.groupA}).EnumType());`))
                    .should.equal('2|GR A|43');
                (await members(saved.groupA)).should.deepEqual([saved.original, saved.copy].toSorted((a, b) => a - b));
                (await members(saved.groupB)).should.deepEqual([saved.original, saved.copy].toSorted((a, b) => a - b));
            });
        });

        cleanupTest();
    });
});
