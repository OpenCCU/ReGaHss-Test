/* global describe, it, before */
/* eslint-disable prefer-arrow-callback, capitalized-comments, unicorn/no-await-expression-member */

// Copying an enumeration into another object with enum.EnumCopyTo(id): the
// WebUI edits a copy of a favorite (EnumCopyTo() without an ID) and copies it
// back into the favorite when it is saved (see /www/rega/esp/favorites.fn).
// The target has to be of the same type and, for an enumeration, of the same
// enumeration type: up to R1.00.0388.0287 ReGaHss copied into any existing
// object and returned true. An object of another type (e.g. a favorite, a
// device or a system variable) took the name of the copied enumeration, an
// enumeration of another enumeration type (e.g. a function or the enumeration
// of the rooms) took its name, members and enumeration type as well.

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

// the first device, its first channel and the first data point of that channel
const device = 'dom.GetObject(ID_DEVICES).GetAt(0)';
const channel = `dom.GetObject(${device}).Channels().GetAt(0)`;
const datapoint = `dom.GetObject(${channel}).DPs().GetAt(0)`;

// creates an enumeration of the given type in the collection with the given
// ID, returns its ID
async function createEnum(name, type, collection) {
    const output = await exec(`
object e = dom.CreateObject(OT_ENUM, ${JSON.stringify(name)});
e.EnumType(${type});
if (dom.GetObject(${collection}).Add(e)) { Write(e.ID()); }`);
    Number(output).should.be.above(0, name + ' not created: ' + output);
    return Number(output);
}

// ID, name, type and, for an enumeration, enumeration type, number of members
// and members of an object (EnumUsedIDs() of a favorite is empty)
const describeObject = selector => exec(`
object t = dom.GetObject(${selector});
string s = t.ID() # "|" # t.Name() # "|" # t.TypeName();
if (t.IsTypeOf(OT_ENUM)) { s = s # "|" # t.EnumType() # "|" # t.Count() # "|" # t.EnumUsedIDs(); }
Write(s);`);

const copyTo = (source, target) => exec(`Write(dom.GetObject(${source}).EnumCopyTo(${target}));`);

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    describe('copying an enumeration into another object (EnumCopyTo)', function () {
        // added in ReGaHss R1.00.0388.0288
        before(function () {
            requireRegaVersion(this, 'R1.00.0388.0288');
        });

        initTest({sim: false});

        describe('EnumCopyTo(id)', function () {
            const ids = {};

            it('should create rooms, a function, a system variable and a program', async function () {
                this.timeout(30_000);
                ids.roomA = await createEnum('EC Room A', 'etRoom', 'ID_ROOMS');
                ids.roomB = await createEnum('EC Room B', 'etRoom', 'ID_ROOMS');
                ids.function = await createEnum('EC Function', 'etFunction', 'ID_FUNCTIONS');
                // (members of the rooms and of the function)
                (await exec(`object ch = dom.GetObject(${channel}); Write(dom.GetObject(${ids.roomA}).Add(ch.ID()) # dom.GetObject(${ids.function}).Add(ch.ID()));`)).should.equal('truetrue');
                await createSysvars({'EC Var': 'number'});
                ids.program = await createProgram({name: 'EC Program', rules: [{destinations: [{sysvar: 'EC Var', value: 1}]}]});
                ids.favorite = Number(await exec('Write(dom.GetObject(dom.GetObject(ID_FAVORITES).GetAt(0)).ID());'));
                ids.favorite.should.be.above(0);
            });

            it('should copy a favorite into its copy and back (like the WebUI)', async function () {
                const original = await describeObject(ids.favorite);
                const copy = Number(await exec(`object c = dom.GetObject(${ids.favorite}).EnumCopyTo(); c.EnCopyID(${ids.favorite}); Write(c.ID());`));
                copy.should.be.above(0);
                (await exec(`Write(dom.GetObject(${copy}).Add(dom.GetObject(${channel}).ID()));`)).should.equal('true');
                (await copyTo(copy, ids.favorite)).should.equal('true');
                await exec(`dom.DeleteObject(${copy}); dom.GetObject(${ids.favorite}).EnCopyID(ID_ERROR);`);
                // (ID, name, type and enumeration type unchanged, one member more)
                const [id, name, type, enumType, count] = original.split('|');
                (await describeObject(ids.favorite)).should.startWith([id, name, type, enumType, Number(count) + 1].join('|') + '|');
            });

            it('should copy a room into another room', async function () {
                (await copyTo(ids.roomA, ids.roomB)).should.equal('true');
                const roomA = (await describeObject(ids.roomA)).split('|');
                const roomB = (await describeObject(ids.roomB)).split('|');
                roomB.slice(1).should.deepEqual(roomA.slice(1));
                await exec(`dom.GetObject(${ids.roomB}).Name("EC Room B");`);
            });

            it('should copy a room into itself', async function () {
                const unchanged = await describeObject(ids.roomA);
                (await copyTo(ids.roomA, ids.roomA)).should.equal('true');
                (await describeObject(ids.roomA)).should.equal(unchanged);
            });

            it('should not copy a room into an object which does not exist', async function () {
                (await exec('object o = dom.GetObject(65534); if (!o) { Write("none"); }')).should.equal('none');
                (await copyTo(ids.roomA, 'ID_ERROR')).should.equal('false');
                (await copyTo(ids.roomA, 65_534)).should.equal('false');
            });

            // (the copied enumeration, the target and what they are)
            const cases = [
                ['a room', 'roomA', 'a function', 'function', 'an enumeration of another enumeration type'],
                ['a room', 'roomA', 'the enumeration of the rooms', 'ID_ROOMS', 'an enumeration of another enumeration type'],
                ['a room', 'roomA', 'the enumeration of the functions', 'ID_FUNCTIONS', 'an enumeration of another enumeration type'],
                ['a function', 'function', 'a room', 'roomB', 'an enumeration of another enumeration type'],
                ['the enumeration of the rooms', 'ID_ROOMS', 'a room', 'roomB', 'an enumeration of another enumeration type'],
                ['the enumeration of the rooms', 'ID_ROOMS', 'the enumeration of the functions', 'ID_FUNCTIONS', 'an enumeration of another enumeration type'],
                ['a room', 'roomA', 'a favorite', 'favorite', 'an object of another type'],
                ['a favorite', 'favorite', 'a room', 'roomB', 'an object of another type'],
                ['a room', 'roomA', 'a device', device, 'an object of another type'],
                ['a room', 'roomA', 'a channel', channel, 'an object of another type'],
                ['a room', 'roomA', 'a data point', datapoint, 'an object of another type'],
                ['a room', 'roomA', 'a system variable', 'dom.GetObject("EC Var").ID()', 'an object of another type'],
                ['a room', 'roomA', 'a program', 'program', 'an object of another type'],
                ['a function', 'function', 'the enumeration of the programs', 'ID_PROGRAMS', 'an object of another type']
            ];

            for (const [sourceName, source, targetName, target, kind] of cases) {
                it(`should not copy ${sourceName} into ${targetName} (${kind})`, async function () {
                    const sourceId = ids[source] ?? source;
                    const targetId = ids[target] ?? target;
                    const unchangedSource = await describeObject(sourceId);
                    const unchangedTarget = await describeObject(targetId);
                    (await copyTo(sourceId, targetId)).should.equal('false');
                    (await describeObject(targetId)).should.equal(unchangedTarget);
                    (await describeObject(sourceId)).should.equal(unchangedSource);
                });
            }
        });

        cleanupTest();
    });
});
