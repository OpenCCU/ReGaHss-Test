/* global describe, it, before */
/* eslint-disable prefer-arrow-callback, capitalized-comments, no-await-in-loop, unicorn/no-await-expression-member */

// Conditions "any value" of programs (ConditionType 16): met by each value of
// their data point or system variable, e.g. to execute a program on each
// position of a window handle or on each new temperature. The trigger of the
// condition decides when it triggers the program: "on change" when the value
// of the event differs from the value before it, "on update" on each event
// and "check only" never.
// see https://github.com/OpenCCU/OpenCCU/issues/1157

const {
    regaLabel,
    initTest,
    cleanupTest,
    simulator,
    requireRegaVersion
} = require('../lib/helper.js');
const {
    sleep, exec, createSysvars, createProgram, set, value, until, increment
} = require('../lib/script-helpers.js');

require('should');

const anyValue = 16;

// sets the comparison of the single conditions of the program to "any value"
// (as the WebUI does after the data point or system variable was selected)
async function setAnyValue(program, conditions = 1) {
    const lines = [`object rule = dom.GetObject(${JSON.stringify(program)}).Rule();`];
    for (let index = 0; index < conditions; index++) {
        lines.push(`rule.RuleCondition(0).CndSingleCondition(${index}).ConditionType(${anyValue});`);
    }

    await exec(lines.join('\n'));
}

// creates the counters "<name> Then" and "<name> Else" and the program
// "<name> Prg": if the condition is met, count in "<name> Then", else in
// "<name> Else"
async function createAnyValueProgram(name, condition) {
    await createSysvars({[name + ' Then']: 'number', [name + ' Else']: 'number'});
    // (the value events of the system variables created and set before are
    // processed asynchronously: one still pending would trigger the new program)
    await settle();
    await createProgram({
        name: name + ' Prg',
        // (each trigger counts: a trigger must not cancel the activity of the
        // trigger before it, which may not have been executed yet when several
        // events are processed right after each other)
        rules: [
            {conditions: [[condition]], destinations: [increment(name + ' Then')], breakOnRestart: false},
            {destinations: [increment(name + ' Else')], breakOnRestart: false}
        ]
    });
    await setAnyValue(name + ' Prg');
}

async function counts(name) {
    return Number(await value(name + ' Then')) + ' ' + Number(await value(name + ' Else'));
}

// waits until the value events of the system variables set before have been
// processed (they are processed in order: a marker program counts the event
// of the marker set afterwards)
async function settle() {
    if (await exec('object o = dom.GetObject("AV Settle Prg"); if (o) { Write("ok"); }') !== 'ok') {
        await createSysvars({'AV Settle Marker': 'bool', 'AV Settle Count': 'number'});
        await createProgram({
            name: 'AV Settle Prg',
            rules: [{conditions: [[{sysvar: 'AV Settle Marker', value: true, trigger: 'update'}]], destinations: [increment('AV Settle Count')]}]
        });
    }

    const count = Number(await value('AV Settle Count'));
    await set('AV Settle Marker', true);
    await until(async () => Number(await value('AV Settle Count')) > count, true);
    // (the destinations of the programs run asynchronously)
    await sleep(300);
}

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    initTest({sim: true});

    describe('conditions "any value"', function () {
        // added in ReGaHss R1.00.0388.0277
        before(function () {
            requireRegaVersion(this, 'R1.00.0388.0277');
        });

        it('should trigger on each change of the value of a value list ("on change")', async function () {
            this.timeout(60_000);
            await exec(`
object list = dom.GetObject(ID_SYSTEM_VARIABLES);
object sv = dom.CreateObject(OT_VARDP, "AV Enum");
list.Add(sv.ID());
sv.ValueType(ivtInteger); sv.ValueSubType(istEnum); sv.ValueList("a;b;c"); sv.State(0);
dom.RTUpdate(0);
            `);
            await createAnyValueProgram('AV Enum', {sysvar: 'AV Enum', value: 0, trigger: 'change'});
            // (each value, also the one of the condition created before, but not
            // the same value again; the condition is met by each value, so that
            // "else" is never executed)
            for (const [newValue, expected] of [[1, '1 0'], [1, '1 0'], [2, '2 0'], [2, '2 0'], [0, '3 0']]) {
                await set('AV Enum', newValue);
                await settle();
                (await counts('AV Enum')).should.equal(expected, 'after ' + newValue);
            }
        });

        it('should trigger on each change of the value of a logic value and a string ("on change")', async function () {
            this.timeout(60_000);
            await createSysvars({'AV Bool': 'bool', 'AV String': 'string'});
            await createAnyValueProgram('AV Bool', {sysvar: 'AV Bool', value: true, trigger: 'change'});
            await createAnyValueProgram('AV String', {sysvar: 'AV String', value: 'x', trigger: 'change'});
            for (const [newValue, expected] of [[true, '1 0'], [true, '1 0'], [false, '2 0']]) {
                await set('AV Bool', newValue);
                await settle();
                (await counts('AV Bool')).should.equal(expected, 'after ' + newValue);
            }

            for (const [newValue, expected] of [['a', '1 0'], ['a', '1 0'], ['b', '2 0'], ['', '3 0']]) {
                await set('AV String', newValue);
                await settle();
                (await counts('AV String')).should.equal(expected, 'after "' + newValue + '"');
            }
        });

        it('should trigger on each update of a number ("on update")', async function () {
            this.timeout(60_000);
            await createSysvars({'AV Num': 'number'});
            await createAnyValueProgram('AV Num', {sysvar: 'AV Num', value: 10, trigger: 'update'});
            for (const [newValue, expected] of [[5, '1 0'], [5, '2 0'], [7.5, '3 0'], [-1, '4 0']]) {
                await set('AV Num', newValue);
                await settle();
                (await counts('AV Num')).should.equal(expected, 'after ' + newValue);
            }
        });

        it('should compare the value of the event with the value before the event', async function () {
            this.timeout(60_000);
            await createSysvars({'AV Twice': 'number'});
            await createAnyValueProgram('AV Twice', {sysvar: 'AV Twice', value: 0, trigger: 'change'});
            // (the events are processed after the script: the second and the
            // third event of the same value are no change, the value of the
            // system variable when they are processed does not matter)
            await exec('object sv = dom.GetObject("AV Twice"); sv.State(3); sv.State(3); sv.State(3); sv.State(4); sv.State(4);');
            await settle();
            (await counts('AV Twice')).should.equal('2 0');
        });

        it('should not trigger with "check only", but be met when another condition triggers', async function () {
            this.timeout(60_000);
            await createSysvars({
                'AV Check': 'number', 'AV Check Trigger': 'bool', 'AV Check Then': 'number', 'AV Check Else': 'number'
            });
            // (the value events of the system variables created before are
            // processed asynchronously: the one of "AV Check Trigger" (false)
            // would trigger the new program, executing "else")
            await settle();
            await createProgram({
                name: 'AV Check Prg',
                rules: [
                    {
                        conditions: [[
                            {sysvar: 'AV Check', value: 0, trigger: 'check'},
                            {sysvar: 'AV Check Trigger', value: true, trigger: 'update'}
                        ]],
                        destinations: [increment('AV Check Then')]
                    },
                    {destinations: [increment('AV Check Else')]}
                ]
            });
            await setAnyValue('AV Check Prg');
            for (const newValue of [1, 2, 2]) {
                await set('AV Check', newValue);
            }

            await settle();
            (await counts('AV Check')).should.equal('0 0');
            // (met by any value, so that the other condition decides)
            await set('AV Check Trigger', true);
            await settle();
            (await counts('AV Check')).should.equal('1 0');
            await set('AV Check Trigger', false);
            await settle();
            (await counts('AV Check')).should.equal('1 1');
        });

        it('should trigger on each change and each update of a data point of a device', async function () {
            this.timeout(60_000);
            await createAnyValueProgram('AV Level Change', {datapoint: 'BidCos-RF.BidCoS-RF:48.LEVEL', value: 0, trigger: 'change'});
            await createAnyValueProgram('AV Level Update', {datapoint: 'BidCos-RF.BidCoS-RF:49.LEVEL', value: 0, trigger: 'update'});
            for (const [level, change, update] of [[0.25, '1 0', '1 0'], [0.25, '1 0', '2 0'], [0.5, '2 0', '3 0']]) {
                await simulator().interface('BidCos-RF').event('BidCoS-RF:48', 'LEVEL', level);
                await simulator().interface('BidCos-RF').event('BidCoS-RF:49', 'LEVEL', level);
                await settle();
                (await counts('AV Level Change')).should.equal(change, 'on change after ' + level);
                (await counts('AV Level Update')).should.equal(update, 'on update after ' + level);
            }

            // (several events of a multicall: the value of each event is compared
            // with the value before it)
            await simulator().interface('BidCos-RF').multicallEvents([
                ['BidCoS-RF:48', 'LEVEL', 0.75], ['BidCoS-RF:48', 'LEVEL', 0.75], ['BidCoS-RF:48', 'LEVEL', 0.25]
            ]);
            await settle();
            (await counts('AV Level Change')).should.equal('4 0');
        });

        it('should keep "any value" when another data point or system variable is selected', async function () {
            this.timeout(30_000);
            await createSysvars({'AV Keep': 'number', 'AV Keep Other': 'number'});
            await createAnyValueProgram('AV Keep', {sysvar: 'AV Keep', value: 0, trigger: 'update'});
            const output = await exec(`
object sc = dom.GetObject("AV Keep Prg").Rule().RuleCondition(0).CndSingleCondition(0);
sc.LeftVal(dom.GetObject("AV Keep Other").ID());
Write(sc.ConditionType() # " " # sc.ConditionType2());
            `);
            output.should.equal(anyValue + ' 13');
        });
    });

    cleanupTest();
});
