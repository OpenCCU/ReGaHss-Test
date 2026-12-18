/* global describe, it, before */
/* eslint-disable prefer-arrow-callback, capitalized-comments */

// The rules of the programs lib/program-builder.js creates have the
// ElseIfFlag() the WebUI gives them: true for the "Wenn" and each "Sonst wenn"
// rule, false for the "Sonst" rule. The WebUI shows a rule with
// ElseIfFlag(false) as "Sonst", without its conditions, and its program editor
// (ElseIfToElse(), DnDBranchPermute() in /www/rega/esp/programs.fn) rejects a
// program with conditions in such a rule. The builder used to set the flag of a
// "Sonst wenn" rule only if a "Sonst" rule followed it.

const {
    regaLabel,
    initTest,
    cleanupTest
} = require('../lib/helper.js');
const {exec, createSysvars, createProgram} = require('../lib/script-helpers.js');

require('should');

// the rules of a program as "<number of conditions>:<ElseIfFlag()>"
async function ruleFlags(id) {
    const output = await exec(`
object r = dom.GetObject(${id}).Rule();
string s = "";
while (r) {
  s = s # " " # r.RuleConditions().Count() # ":" # r.ElseIfFlag();
  r = r.RuleSubRule();
}
Write(s);`);
    return output.trim();
}

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    // initialize test environment
    initTest(false);

    describe('ElseIfFlag() of the rules of the programs of lib/program-builder.js', function () {
        before(async function () {
            await createSysvars({'PB Var': 'number', 'PB Result': 'string'});
        });

        const ifRule = value => ({
            conditions: [[{
                sysvar: 'PB Var', compare: '==', value, trigger: 'update'
            }]],
            destinations: [{sysvar: 'PB Result', value: 'if ' + value}]
        });
        const elseRule = {destinations: [{sysvar: 'PB Result', value: 'else'}]};

        const cases = [
            {name: 'IF', rules: [ifRule(1)], expected: '1:true'},
            {name: 'IF, ELSE', rules: [ifRule(1), elseRule], expected: '1:true 0:false'},
            {name: 'IF, ELSE IF', rules: [ifRule(1), ifRule(2)], expected: '1:true 1:true'},
            {name: 'IF, ELSE IF, ELSE IF', rules: [ifRule(1), ifRule(2), ifRule(3)], expected: '1:true 1:true 1:true'},
            {name: 'IF, ELSE IF, ELSE', rules: [ifRule(1), ifRule(2), elseRule], expected: '1:true 1:true 0:false'}
        ];
        for (const {name, rules, expected} of cases) {
            it(`should create the rules ${name} as ${expected}`, async function () {
                const id = await createProgram({name: 'PB ' + name, rules});
                const flags = await ruleFlags(id);
                flags.should.equal(expected);
            });
        }
    });

    // cleanup test environment
    cleanupTest();
});
