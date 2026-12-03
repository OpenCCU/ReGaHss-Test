/* global describe, it, before */
/* eslint-disable prefer-arrow-callback, capitalized-comments, no-await-in-loop, max-nested-callbacks, unicorn/no-await-expression-member */

// Scripts of programs executed at the same time: with worker threads of the
// programs (ProgramWorkerThreads > 1, see 38-program-workers.js) only one
// script of a program is executed at a time by default, as the scripts share
// their variables (ScriptVariableScope=global) and thus one script engine.
// With ScriptVariableScope=local the variables of a script are local to its
// execution and each script is executed by a script engine of its own, so
// that the scripts of different programs are executed at the same time: a
// script waiting for system.Exec() does not delay the scripts of other
// programs any more. The session variables (system.SetSessionVar()) are
// still shared by the scripts.

const {
    regaLabel,
    initTest,
    cleanupTest,
    requireRegaVersion
} = require('../lib/helper.js');
const {
    sleep, exec, createSysvars, createProgram, set, value, until
} = require('../lib/script-helpers.js');

require('should');

// destination script setting a system variable
const assign = (name, expression) => `dom.GetObject("${name}").State(${expression});`;
// destination script waiting for a command running for the given seconds
const block = seconds => `string so; string se; system.Exec("sleep ${seconds}", &so, &se);`;

const onTrue = sysvar => [[{sysvar, value: true, trigger: 'update'}]];

describe('Running ' + __filename.split('/').reverse()[0] + ' [' + regaLabel + ']', function () {
    initTest({sim: false, normalOperation: true, config: {ProgramWorkerThreads: 4, ScriptVariableScope: 'local'}});

    describe('scripts of programs with local variables (ProgramWorkerThreads=4, ScriptVariableScope=local)', function () {
        // added in ReGaHss R1.00.0388.0279
        before(function () {
            requireRegaVersion(this, 'R1.00.0388.0279');
        });

        describe('scripts waiting for system.Exec()', function () {
            const names = ['A', 'B', 'C'];
            let started;

            it('should create the programs', async function () {
                this.timeout(30_000);
                const variables = {'PS Go': 'bool', 'PS Quick': 'bool'};
                for (const name of names) {
                    variables['PS ' + name + ' Start'] = 'bool';
                    variables['PS ' + name + ' Done'] = 'bool';
                    variables['PS ' + name + ' Var'] = 'string';
                }

                await createSysvars(variables);
                // each script sets a variable of its own, waits for 3 seconds and
                // writes the variable to a system variable
                for (const name of names) {
                    await createProgram({
                        name: 'PS ' + name,
                        rules: [{
                            conditions: onTrue('PS Go'),
                            destinations: [
                                {script: `string v = "${name}";` + assign('PS ' + name + ' Start', 'true') + block(3) + assign('PS ' + name + ' Var', 'v')},
                                {sysvar: 'PS ' + name + ' Done', value: true}
                            ]
                        }]
                    });
                }

                await createProgram({
                    name: 'PS Quick',
                    rules: [{conditions: onTrue('PS Go'), destinations: [{script: assign('PS Quick', 'true')}]}]
                });
            });

            it('should start the scripts of all programs while the first ones are waiting', async function () {
                this.timeout(30_000);
                started = Date.now();
                await set('PS Go', true);
                for (const name of names) {
                    await until(() => value('PS ' + name + ' Start'), 'true', 2000);
                }

                await until(() => value('PS Quick'), 'true', 2000);
                (Date.now() - started).should.be.below(2500);
                for (const name of names) {
                    (await value('PS ' + name + ' Done')).should.equal('false');
                }
            });

            it('should finish the scripts after their own waiting time', async function () {
                this.timeout(30_000);
                for (const name of names) {
                    await until(() => value('PS ' + name + ' Done'), 'true', 10_000);
                }

                // (one after another they would take 9 seconds)
                (Date.now() - started).should.be.aboveOrEqual(3000);
                (Date.now() - started).should.be.below(7000);
            });

            it('should keep the variables of each script', async function () {
                for (const name of names) {
                    (await value('PS ' + name + ' Var')).should.equal(name);
                }
            });
        });

        describe('session variables', function () {
            it('should share the session variables with a script executed at the same time', async function () {
                this.timeout(30_000);
                await createSysvars({
                    'PS Set': 'bool', 'PS Get': 'bool', 'PS Set Active': 'bool', 'PS Seen': 'string', 'PS Own': 'string', 'PS Active Seen': 'string'
                });
                await createProgram({
                    name: 'PS Setter',
                    rules: [{
                        conditions: onTrue('PS Set'),
                        // (active while the script is waiting)
                        destinations: [{script: 'string own = "setter"; system.SetSessionVar("psShared", "from setter");' + assign('PS Set Active', 'true') + block(3) + assign('PS Set Active', 'false')}]
                    }]
                });
                // (the variable "own" of the other script is not known here)
                await createProgram({
                    name: 'PS Getter',
                    rules: [{
                        conditions: onTrue('PS Get'),
                        // (notes whether the script of the setter is waiting when it is executed)
                        destinations: [{script: assign('PS Active Seen', 'dom.GetObject("PS Set Active").Value()') + assign('PS Own', 'system.IsVar("own")') + assign('PS Seen', 'system.GetSessionVar("psShared")')}]
                    }]
                });

                await set('PS Set', true);
                await until(() => value('PS Set Active'), 'true', 5000);
                await set('PS Get', true);
                await until(() => value('PS Seen'), 'from setter', 10_000);
                // (executed while the script of the setter was still waiting)
                (await value('PS Active Seen')).should.equal('true');
                (await value('PS Own')).should.equal('false');
                (await exec('Write(system.GetSessionVar("psShared"));')).should.equal('from setter');
            });
        });

        describe('many scripts at the same time', function () {
            const programs = 8;
            const rounds = 25;

            it('should execute each script of each program', async function () {
                this.timeout(120_000);
                const variables = {'PS Load': 'bool'};
                for (let index = 0; index < programs; index++) {
                    variables['PS Count ' + index] = 'number';
                }

                await createSysvars(variables);
                // each script counts with a local variable, uses the shared session
                // variables and objects of the object model
                for (let index = 0; index < programs; index++) {
                    await createProgram({
                        name: 'PS Load ' + index,
                        rules: [{
                            conditions: onTrue('PS Load'),
                            // (each trigger counts, see 37-condition-any-value.js)
                            breakOnRestart: false,
                            destinations: [{
                                script: `
integer n = 0;
integer i = 0;
while (i < 200) { n = n + ${index + 1}; i = i + 1; }
system.SetSessionVar("psLoad${index}", n);
system.SetSessionVar("psLoadAll", ${index});
string id;
integer objects = 0;
foreach (id, dom.GetObject(ID_SYSTEM_VARIABLES).EnumUsedIDs()) {
  if (dom.GetObject(id)) { objects = objects + 1; }
}
object c = dom.GetObject("PS Count ${index}");
if ((n == ${200 * (index + 1)}) && (objects > 0) && (system.GetSessionVar("psLoad${index}") == n)) { c.State(c.Value() + 1); }
`
                            }]
                        }]
                    });
                }

                for (let round = 0; round < rounds; round++) {
                    await set('PS Load', true);
                    await sleep(40);
                }

                for (let index = 0; index < programs; index++) {
                    await until(async () => Number(await value('PS Count ' + index)), rounds, 30_000);
                }

                (await exec('Write(system.GetSessionVar("psLoad3"));')).should.equal('800');
            });
        });
    });

    cleanupTest();
});
