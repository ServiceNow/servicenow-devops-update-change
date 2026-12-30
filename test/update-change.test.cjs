const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { once } = require('node:events');
const http = require('node:http');
const path = require('node:path');
const { test } = require('node:test');

const entryPoint = path.resolve(__dirname, '../dist/index.js');

async function runAction(responseStatus, responseBody) {
    const requests = [];
    const server = http.createServer((req, res) => {
        requests.push([req.method, req.url]);
        req.resume();
        res.writeHead(responseStatus, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(responseBody));
    });

    server.listen(0, '127.0.0.1');
    await once(server, 'listening');

    try {
        // Use only fixture inputs; do not inherit integration credentials or proxy settings.
        const child = spawn(process.execPath, [entryPoint], {
            env: {
                'INPUT_INSTANCE-URL': 'http://127.0.0.1:' + server.address().port,
                'INPUT_TOOL-ID': 'fixture-tool',
                'INPUT_DEVOPS-INTEGRATION-TOKEN': 'fixture-token',
                'INPUT_CHANGE-REQUEST-NUMBER': 'CHG123456',
                'INPUT_CHANGE-REQUEST-DETAILS': '{"short_description":"Test update"}',
                'INPUT_CONTEXT-GITHUB': '{}'
            },
            stdio: ['ignore', 'pipe', 'pipe'],
            timeout: 10000
        });
        let stdout = '';
        child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk; });
        // Drain stderr, but assert the actual runner error annotation on stdout.
        child.stderr.resume();
        const [code, signal] = await once(child, 'close');
        assert.equal(signal, null);
        assert.deepEqual(requests, [
            ['PUT', '/api/sn_devops/v2/devops/orchestration/changeInfo?changeRequestNumber=CHG123456']
        ]);
        return {
            code,
            errors: stdout.split('\n').filter(line => line.startsWith('::error::')),
            statuses: [...stdout.matchAll(/::set-output name=status::([^\r\n]*)/g)].map(match => match[1])
        };
    } finally {
        await new Promise((resolve, reject) => server.close(err => err ? reject(err) : resolve()));
    }
}

async function assertFailure(responseStatus, responseBody, expectedMessage) {
    const actual = await runAction(responseStatus, responseBody);
    assert.deepEqual(actual, {
        code: 1,
        errors: ['::error::' + expectedMessage],
        statuses: ['NOT-STARTED', 'FAILURE']
    });
}

for (const status of [403, 404, 409, 422, 429, 503]) {
    test('HTTP ' + status + ' fails with one diagnostic and FAILURE status', async () => {
        await assertFailure(status, {},
            'Response Code from ServiceNow is ' + status + '. Please check ServiceNow logs for more details.');
    });
}

test('HTTP 401 retains the credential diagnostic', async () => {
    await assertFailure(401, {}, 'Invalid Credentials. Please correct the credentials and try again.');
});

for (const status of [405, 500]) {
    test('HTTP ' + status + ' retains its existing diagnostic', async () => {
        await assertFailure(status, {},
            'Response Code from ServiceNow is ' + status + '. Please check ServiceNow logs for more details.');
    });
}

test('HTTP 400 retains the structured error message', async () => {
    await assertFailure(400, {error: {message: 'Missing field.'}},
        'ServiceNow DevOps Update Change is not Succesful.Missing field. Please provide valid inputs.');
});

test('HTTP 400 retains multiple validation messages', async () => {
    await assertFailure(400, {result: {details: {errors: [
        {message: 'Missing field.'}, {message: 'Invalid value.'}
    ]}}},
    'ServiceNow DevOps Update Change is not Succesful.Missing field. Please provide valid inputs.Invalid value. Please provide valid inputs.');
});

test('HTTP 400 without a structured error retains the existing message', async () => {
    await assertFailure(400, {}, 'ServiceNow DevOps Update Change is not Succesful.');
});

test('HTTP 200 retains successful output and exits zero', async () => {
    assert.deepEqual(await runAction(200, {result: {status: 'SUCCESS', message: 'Updated'}}), {
        code: 0,
        errors: [],
        statuses: ['NOT-STARTED', 'SUCCESS']
    });
});
