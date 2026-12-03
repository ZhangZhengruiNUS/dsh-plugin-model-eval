import test from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {join} from 'node:path';
import {driverEnvironment,driverFailureTail} from '../../src/runtime/driver-env.ts';
import {createCodeRunner} from '../../src/runtime/runner.ts';
import {selfcheckEnvironment} from '../../src/resources/selfcheck.ts';

const runtimeRoot=fileURLToPath(new URL('../../resources/runtime/',import.meta.url));
const limits={wallMs:20000,memoryBytes:268435456,computeBudget:8000000000};

test('the driver environment keeps only the CPU architecture fact the native library needs',()=>{
  assert.deepEqual(driverEnvironment(),{PROCESSOR_ARCHITECTURE:'AMD64'});
  // Nothing else from the user environment may reach the sandbox driver.
  assert.deepEqual(Object.keys(driverEnvironment()),['PROCESSOR_ARCHITECTURE']);
  assert.equal(driverFailureTail('Traceback\n  File "x", line 1\nRuntimeError: unsupported architecture for wasmtime: '),
    'RuntimeError: unsupported architecture for wasmtime:');
  assert.equal(driverFailureTail('x'.repeat(1000)).length,240);
  assert.equal(driverFailureTail(''),'');
});

test('the packaged WASM driver actually runs under the isolated environment',async()=>{
  const outcome=await createCodeRunner(runtimeRoot).runCode({id:'env-regression',entryPoint:'f',cases:[{args:[],expected:{t:'int',v:'42'}}]},
    'def f(): return 42',limits,new AbortController().signal);
  assert.deepEqual(outcome,{kind:'passed',elapsedMs:outcome.elapsedMs});
  await selfcheckEnvironment(fileURLToPath(new URL('../../resources/',import.meta.url)));
});
