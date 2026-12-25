// Run with `node --experimental-transform-types --test tests/pan123-webdav.test.mjs`.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { extname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { test } from 'node:test';

const workerSource = new URL('../src/worker/', import.meta.url).href;
const fileHubConfig = new URL('../file-hub.config.json', import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(workerSource)) {
      // Provide the Durable Object context when exercising the real store in Node.
      if (specifier === 'cloudflare:workers') {
        return nextResolve('data:text/javascript,export class DurableObject { constructor(ctx, env) { this.ctx = ctx; this.env = env; } }', context);
      }
      if (specifier.startsWith('.') && !extname(specifier)) {
        try {
          return nextResolve(`${specifier}.ts`, context);
        } catch (error) {
          if (error.code !== 'ERR_MODULE_NOT_FOUND') throw error;
          return nextResolve(`${specifier}/index.ts`, context);
        }
      }
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === fileHubConfig) {
      return nextLoad(url, { ...context, importAttributes: { type: 'json' } });
    }
    return nextLoad(url, context);
  },
});

const { createPan123Storage, Pan123WebDav } = await import('../src/worker/pan123-webdav.ts');
const { default: app, Pan123ShareStore } = await import('../src/worker/index.ts');
const endpoint = new URL('https://webdav.123pan.cn/webdav/file-hub/');
const davCredentials = {
  PAN123_WEBDAV_USERNAME: 'fixture-user',
  PAN123_WEBDAV_PASSWORD: 'fixture-password',
};
const workerEnv = {
  ...davCredentials,
  FILE_HUB_PASSWORD: 'fixture-login',
  FILE_HUB_SESSION_SECRET: 'fixture-independent-session-signing-value',
};
const downloadUrl = 'https://edge.pd1.cjjd19.com/signed/download?signature=fixture';
const modifiedAt = 'Tue, 10 Mar 2026 03:00:00 GMT';

function adapter() {
  return new Pan123WebDav(new URL(endpoint), 'fixture-user', 'fixture-password');
}

function workerRequest(path, options) {
  return app.request(path, options, workerEnv);
}

async function signIn() {
  const response = await workerRequest('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: workerEnv.FILE_HUB_PASSWORD }),
  });
  assert.equal(response.status, 200);
  return (await response.json()).token;
}

function sqliteShareFixture(t, initialize) {
  const database = new DatabaseSync(':memory:');
  t.after(() => database.close());
  initialize?.(database);
  const legacyValues = new Map();
  let alarmTime = null;
  const storage = {
    sql: {
      exec(query, ...bindings) {
        const statement = database.prepare(query);
        const readsRows = statement.columns().length > 0;
        const rows = readsRows ? statement.all(...bindings).map((row) => ({ ...row })) : [];
        const rowsWritten = readsRows ? 0 : Number(statement.run(...bindings).changes);
        return {
          rowsWritten,
          toArray: () => rows,
          one() {
            assert.equal(rows.length, 1);
            return rows[0];
          },
          [Symbol.iterator]: () => rows[Symbol.iterator](),
        };
      },
    },
    transactionSync(operation) {
      database.exec('BEGIN');
      try {
        const result = operation();
        database.exec('COMMIT');
        return result;
      } catch (error) {
        database.exec('ROLLBACK');
        throw error;
      }
    },
    async get(key) { return legacyValues.get(key); },
    async put(key, value) { legacyValues.set(key, value); },
    async delete(key) { return legacyValues.delete(key); },
    async transaction(operation) { return operation(storage); },
    async getAlarm() { return alarmTime; },
    async setAlarm(time) { alarmTime = Number(time); },
    async deleteAlarm() { alarmTime = null; },
  };
  const env = {
    ...workerEnv,
    PAN123_SHARES: {
      getByName(username) {
        assert.equal(username, workerEnv.PAN123_WEBDAV_USERNAME);
        return store;
      },
    },
  };
  const store = new Pan123ShareStore({ storage, blockConcurrencyWhile: (callback) => callback() }, env);
  return { env, storage, store };
}

function resource(href, { folder = false, size = 5, etag } = {}) {
  return `<d:response>
    <d:href>${href}</d:href>
    <d:propstat>
      <d:prop>
        <d:resourcetype>${folder ? '<d:collection/>' : ''}</d:resourcetype>
        <d:getlastmodified>${modifiedAt}</d:getlastmodified>
        <d:getcontentlength>${size}</d:getcontentlength>
        ${etag ? `<d:getetag>${etag}</d:getetag>` : ''}
      </d:prop>
      <d:status>HTTP/1.1 200 OK</d:status>
    </d:propstat>
  </d:response>`;
}

function propertyResponse(...resources) {
  return new Response(`<?xml version="1.0" encoding="UTF-8"?>
    <d:multistatus xmlns:d="DAV:">${resources.join('')}</d:multistatus>`, {
    status: 207,
    headers: { 'Content-Type': 'application/xml; charset=utf-8' },
  });
}

function mockDav(t, respond, { allowDownloadRedirect = false } = {}) {
  return t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input instanceof Request ? input.url : input);
    const method = options?.method ?? (input instanceof Request ? input.method : 'GET');
    const headers = new Headers(options?.headers ?? (input instanceof Request ? input.headers : undefined));
    const body = options?.body ?? (input instanceof Request ? input.body : null);
    const redirect = options?.redirect ?? (input instanceof Request ? input.redirect : 'follow');
    if (allowDownloadRedirect && url.href === downloadUrl) {
      assert.equal(headers.get('Authorization'), null);
    } else {
      assert.equal(url.origin, endpoint.origin);
      assert.equal(headers.get('Authorization'), `Basic ${btoa('fixture-user:fixture-password')}`);
    }
    return respond({ url, method, headers, body, redirect });
  });
}

test('uses the fixed file-hub mount with just credentials and decodes names once', async (t) => {
  const filename = '合同 100%.txt';
  const encodedFile = `${endpoint.pathname}${encodeURIComponent(filename)}`;
  const folderName = '报价 & 备注';
  const escapedFolder = `${endpoint.pathname}${encodeURIComponent(folderName).replace('%26', '&amp;')}/`;
  mockDav(t, ({ url, method, headers }) => {
    assert.equal(method, 'PROPFIND');
    assert.equal(headers.get('Depth'), '1');
    assert.equal(url.href, endpoint.href);
    return propertyResponse(
      resource(endpoint.pathname, { folder: true }),
      resource(escapedFolder, { folder: true }),
      resource(`${endpoint.origin}${encodedFile}`),
      resource(`${endpoint.pathname}nested/inner.txt`),
      resource('/webdav/another-folder/secret.txt'),
      resource('/webdav/file-hub-sibling/secret.txt'),
      resource(`https://other.example${endpoint.pathname}secret.txt`),
    );
  });

  assert.equal(createPan123Storage({ ...davCredentials, PAN123_WEBDAV_USERNAME: undefined }), undefined);
  assert.equal(createPan123Storage({ ...davCredentials, PAN123_WEBDAV_PASSWORD: undefined }), undefined);
  const storage = createPan123Storage(davCredentials);
  assert.ok(storage);
  const page = await storage.list('');
  assert.deepEqual(page.files, [{ id: filename, name: filename, size: 5, uploadedAt: new Date(modifiedAt).toISOString() }]);
  assert.deepEqual(page.folders, [{ id: `${folderName}/`, name: folderName }]);
});

test('rejects absolute IDs and dot traversal without sending a DAV request', async (t) => {
  const fetchDav = mockDav(t, () => assert.fail('invalid ID reached the DAV server'));
  const storage = createPan123Storage(davCredentials);
  assert.ok(storage);
  const invalidId = { code: 'invalid_id', status: 400 };
  for (const folder of ['../', 'nested/../../', '/webdav/', new URL('/webdav/', endpoint).href]) {
    await assert.rejects(storage.list(folder), invalidId);
  }
  for (const file of ['../secret.txt', '/webdav/secret.txt', new URL('/webdav/secret.txt', endpoint).href]) {
    await assert.rejects(storage.openFile(file), invalidId);
  }
  assert.equal(fetchDav.mock.callCount(), 0);
});

test('uploads with a create-only condition and preserves an existing file on conflict', async (t) => {
  let uploads = 0;
  const folder = `${endpoint.pathname}folder/`;
  const file = `${folder}new%20file.txt`;
  mockDav(t, async ({ url, method, headers, body }) => {
    if (method === 'PROPFIND') {
      assert.equal(headers.get('Depth'), '0');
      if (`${url.pathname.replace(/\/$/, '')}/` === folder) {
        return propertyResponse(resource(folder, { folder: true }));
      }
      assert.equal(url.pathname, file);
      return uploads ? propertyResponse(resource(file)) : new Response(null, { status: 404 });
    }
    assert.equal(method, 'PUT');
    assert.equal(url.pathname, file);
    assert.equal(headers.get('If-None-Match'), '*');
    assert.equal(headers.get('Content-Type'), 'text/plain');
    assert.equal(await new Response(body).text(), 'hello');
    uploads += 1;
    return new Response(null, { status: uploads === 1 ? 201 : 412 });
  });

  const storage = adapter();
  const body = new TextEncoder().encode('hello').buffer;
  const result = await storage.createFile('folder/', 'new file.txt', body, 'text/plain');
  assert.deepEqual({ id: result?.id, name: result?.name, size: result?.size }, { id: 'folder/new file.txt', name: 'new file.txt', size: 5 });
  assert.equal(await storage.createFile('folder/', 'new file.txt', body, 'text/plain'), null);
  assert.ok(uploads >= 1);
});

test('upload reuses confirmed metadata and returns before a slow redirect', { timeout: 5000 }, async (t) => {
  const { env, store } = sqliteShareFixture(t);
  const id = 'slow.txt';
  const headers = { Authorization: `Bearer ${await signIn()}` };
  const pending = [];
  const ready = Promise.withResolvers();
  const redirect = Promise.withResolvers();
  const methods = [];
  let uploaded = false;
  mockDav(t, async ({ url, method, headers }) => {
    methods.push(method);
    if (url.href === endpoint.href) return propertyResponse(resource(url.pathname, { folder: true }));
    if (method === 'PROPFIND') {
      if (!uploaded) return new Response(null, { status: 404 });
      await store.updateResources(['other.txt'], []);
      return propertyResponse(resource(url.pathname, { etag: '"new"' }));
    }
    if (method === 'PUT') {
      uploaded = true;
      return new Response(null, { status: 201 });
    }
    assert.equal(method, 'GET');
    ready.resolve(headers.get('If-Match'));
    return redirect.promise;
  });
  const response = await app.request(`/api/123pan/files?name=${id}`, {
    method: 'POST', headers, body: 'hello',
  }, env, { waitUntil(task) { pending.push(task); } });
  assert.equal(response.status, 201);
  assert.deepEqual(await response.json(), { file: { id, name: id, size: 5, uploadedAt: new Date(modifiedAt).toISOString() } });
  assert.equal(pending.length, 1);
  assert.equal(await ready.promise, '"new"');
  assert.deepEqual(methods, ['PROPFIND', 'PROPFIND', 'PUT', 'PROPFIND', 'GET']);
  const saved = await store.getResource(id);
  assert.equal(saved.file.id, id);
  const fresh = { url: `${downloadUrl}&refreshed=1`, expiresAt: Date.now() + 60_000, revision: saved.file.revision };
  await store.putRedirect(id, saved.epoch, fresh, saved.file);
  redirect.resolve(new Response(null, { status: 302, headers: { Location: downloadUrl } }));
  await Promise.all(pending);
  assert.deepEqual((await store.getResource(id)).redirect, fresh);
});

test('moves without overwriting and reads a single range through a signed CDN URL', async (t) => {
  const source = `${endpoint.pathname}source.txt`;
  const folder = `${endpoint.pathname}target/`;
  const destination = `${folder}source.txt`;
  let moved = false;
  mockDav(t, ({ url, method, headers }) => {
    if (method === 'PROPFIND') {
      assert.equal(headers.get('Depth'), '0');
      if (`${url.pathname.replace(/\/$/, '')}/` === folder) {
        return propertyResponse(resource(folder, { folder: true }));
      }
      if (url.pathname === destination && !moved) return new Response(null, { status: 404 });
      assert.equal(url.pathname, moved ? destination : source);
      return propertyResponse(resource(url.pathname));
    }
    if (method === 'MOVE') {
      assert.equal(url.pathname, source);
      assert.equal(headers.get('Destination'), `${endpoint.origin}${destination}`);
      assert.equal(headers.get('Overwrite'), 'F');
      moved = true;
      return new Response(null, { status: 201 });
    }
    assert.equal(method, 'GET');
    assert.equal(headers.get('Range'), 'bytes=2-4');
    if (url.origin === endpoint.origin) {
      assert.equal(url.pathname, destination);
      return new Response(null, { status: 302, headers: { Location: downloadUrl } });
    }
    assert.equal(url.href, downloadUrl);
    return new Response('llo', {
      status: 206,
      headers: { 'Content-Range': 'bytes 2-4/5', 'Content-Length': '3', 'Content-Type': 'text/plain' },
    });
  }, { allowDownloadRedirect: true });

  const storage = adapter();
  const result = await storage.moveFile('source.txt', 'target/');
  assert.equal(result.id, 'target/source.txt');
  assert.ok(moved);
  const content = await storage.openFile(result.id, 'bytes=-3');
  assert.deepEqual(content.range, { start: 2, end: 4 });
  assert.equal(content.file.size, 5);
  assert.equal(await new Response(content.body).text(), 'llo');
});

test('refuses recursive folder deletion and deletes files or empty folders', async (t) => {
  const deletePaths = [];
  const busyFolder = `${endpoint.pathname}full/`;
  const emptyFolder = `${endpoint.pathname}empty/`;
  const file = `${endpoint.pathname}file.txt`;
  let staged;
  mockDav(t, ({ url, method, headers }) => {
    const folderPath = `${url.pathname.replace(/\/$/, '')}/`;
    if (method === 'PROPFIND') {
      if (folderPath === busyFolder) {
        assert.equal(headers.get('Depth'), '1');
        return propertyResponse(resource(busyFolder, { folder: true }), resource(`${busyFolder}child.txt`));
      }
      if (folderPath === emptyFolder || folderPath === staged) {
        assert.equal(headers.get('Depth'), '1');
        return propertyResponse(resource(folderPath, { folder: true }));
      }
      assert.equal(url.pathname, file);
      assert.equal(headers.get('Depth'), '0');
      return propertyResponse(resource(file));
    }
    if (method === 'MOVE') {
      assert.equal(folderPath, emptyFolder);
      assert.equal(headers.get('Overwrite'), 'F');
      staged = new URL(headers.get('Destination')).pathname;
      return new Response(null, { status: 201 });
    }
    assert.equal(method, 'DELETE');
    deletePaths.push(url.pathname.replace(/\/$/, ''));
    return new Response(null, { status: 204 });
  });

  const storage = adapter();
  await assert.rejects(storage.deleteFolder('full/'), { code: 'folder_not_empty', status: 409 });
  assert.deepEqual(deletePaths, []);
  await storage.deleteFile('file.txt');
  await storage.deleteFolder('empty/');
  assert.deepEqual(deletePaths, [file, staged.slice(0, -1)]);
});

test('only treats an explicit missing DAV resource as already deleted', async (t) => {
  const { env, store } = sqliteShareFixture(t);
  const id = 'shared.txt';
  const headers = { Authorization: `Bearer ${await signIn()}` };
  const remove = () => app.request(`/api/123pan/files?id=${id}`, { method: 'DELETE', headers }, env);
  const responses = [
    propertyResponse(),
    propertyResponse(resource(endpoint.pathname + id).replace('200 OK', '403 Forbidden')),
    new Response(null, { status: 404 }),
    new Response(null, { status: 410 }),
  ];
  const dav = mockDav(t, () => responses.shift());
  const file = { id, size: 5, revision: 'published' };
  await store.updateResources([], [file]);
  await store.publish(id, file.revision);
  for (let i = 0; i < 2; i++) {
    const response = await remove();
    assert.equal(response.status, 503);
    assert.equal((await response.json()).error.code, 'pan123_upstream_error');
    assert.deepEqual((await store.getResource(id)).file, file);
    assert.equal(await store.getRevision(id), file.revision);
  }
  assert.equal((await remove()).status, 204);
  assert.equal(await store.getRevision(id), undefined);
  assert.equal((await store.getResource(id)).file, undefined);
  assert.equal((await remove()).status, 204);
  assert.deepEqual(dav.mock.calls.map(({ arguments: [, init] }) => init.method), Array(4).fill('PROPFIND'));
});

test('restores a folder if a concurrent upload arrived before the move', async (t) => {
  const original = `${endpoint.pathname}folder/`;
  let staged;
  let restored = false;
  mockDav(t, ({ url, method, headers }) => {
    if (method === 'PROPFIND') {
      assert.equal(headers.get('Depth'), '1');
      return staged ? propertyResponse(resource(staged, { folder: true }), resource(`${staged}new.txt`))
        : propertyResponse(resource(original, { folder: true }));
    }
    assert.equal(method, 'MOVE');
    assert.equal(headers.get('Overwrite'), 'F');
    const destination = new URL(headers.get('Destination')).pathname;
    if (staged) {
      assert.equal(url.pathname, staged);
      assert.equal(destination, original);
      restored = true;
    } else {
      assert.equal(url.pathname, original);
      staged = destination;
    }
    return new Response(null, { status: 201 });
  });
  await assert.rejects(adapter().deleteFolder('folder/'), { code: 'folder_not_empty', status: 409 });
  assert.ok(restored);
});

test('scopes private tickets to one file and chooses a direct redirect or requested proxy', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const filename = 'private content.txt';
  const filePath = `${endpoint.pathname}${encodeURIComponent(filename)}`;
  const etag = '"private-fixture-version"';
  const davRequests = [];
  let redirects = true;
  let missingFile = false;
  let cdnRequests = 0;
  const fetchDav = mockDav(t, ({ url, method, headers, redirect }) => {
    assert.equal(redirect, 'manual');
    if (url.origin === endpoint.origin) {
      assert.equal(url.pathname, filePath);
      davRequests.push({ method, range: headers.get('Range'), ifMatch: headers.get('If-Match') });
      if (method === 'PROPFIND') {
        assert.equal(headers.get('Depth'), '0');
        return propertyResponse(resource(filePath, { etag }));
      }
      assert.equal(method, 'GET');
      if (missingFile) return new Response(null, { status: 404 });
      return redirects
        ? new Response(null, { status: 302, headers: { Location: downloadUrl } })
        : new Response('hello', { headers: { 'Content-Length': '5', 'Content-Type': 'text/plain' } });
    }
    assert.equal(url.href, downloadUrl);
    assert.equal(method, 'GET');
    cdnRequests += 1;
    if (!headers.has('Range')) {
      return new Response('hello', { headers: { 'Content-Length': '5', 'Content-Type': 'text/plain' } });
    }
    assert.equal(headers.get('Range'), 'bytes=1-3');
    return new Response('ell', {
      status: 206,
      headers: { 'Content-Range': 'bytes 1-3/5', 'Content-Length': '3', 'Content-Type': 'text/plain' },
    });
  }, { allowDownloadRedirect: true });
  const request = workerRequest;
  const linkEndpoint = `/api/123pan/files/content-link?${new URLSearchParams({ id: filename })}`;

  const unauthenticated = await request(linkEndpoint);
  assert.equal(unauthenticated.status, 401);
  assert.equal((await request('/private-content/123pan')).status, 403);

  const token = await signIn();
  const session = { headers: { Authorization: `Bearer ${token}` } };
  const providerList = await request('/api/providers', session);
  assert.equal(providerList.status, 200);
  const { providers } = await providerList.json();
  const privateProvider = providers.find(({ id }) => id === '123pan');
  assert.equal(privateProvider.available, true);
  assert.equal(privateProvider.privateContent, true);
  assert.equal(privateProvider.rootName, 'file-hub');
  const unconfigured = await app.request('/api/providers', session, { ...workerEnv, PAN123_WEBDAV_PASSWORD: '' });
  assert.equal(unconfigured.status, 200);
  const { providers: unconfiguredProviders } = await unconfigured.json();
  const unavailable = unconfiguredProviders.find(({ id }) => id === '123pan');
  assert.equal(unavailable.available, false);
  assert.equal(unavailable.privateContent, undefined);

  const issued = await request(linkEndpoint, session);
  assert.equal(issued.status, 200);
  assert.equal(issued.headers.get('Cache-Control'), 'no-store');
  const { url: link } = await issued.json();
  assert.ok(link.startsWith('/private-content/123pan?'));
  const url = new URL(link, 'http://localhost');
  const ticket = url.searchParams.get('ticket');
  assert.ok(ticket);

  const management = await request('/api/123pan/files', { headers: { Authorization: `Bearer ${ticket}` } });
  assert.equal(management.status, 401);
  assert.equal((await request(`/private-content/r2?ticket=${ticket}`)).status, 403);
  assert.equal((await request(`/private-content/123pan?ticket=${token}`)).status, 403);
  assert.equal(fetchDav.mock.callCount(), 0);

  const ordinaryGet = { method: 'GET', range: null, ifMatch: null };
  const directPreview = await request(link);
  assert.deepEqual(davRequests.splice(0), [ordinaryGet]);
  url.searchParams.set('id', 'other.txt');
  url.searchParams.set('download', '1');
  const directDownload = await request(`${url.pathname}${url.search}`);
  assert.deepEqual(davRequests.splice(0), [ordinaryGet]);
  const rangedDownload = await request(`${url.pathname}${url.search}`, { headers: { Range: 'bytes=-3' } });
  assert.deepEqual(davRequests.splice(0), [
    { method: 'PROPFIND', range: null, ifMatch: null },
    { method: 'GET', range: 'bytes=2-4', ifMatch: etag },
  ]);
  for (const direct of [directPreview, directDownload, rangedDownload]) {
    assert.equal(direct.status, 302);
    assert.equal(direct.headers.get('Location'), downloadUrl);
    assert.ok(direct.headers.get('Cache-Control').split(/,\s*/).includes('no-store'));
    assert.equal(direct.headers.get('Referrer-Policy'), 'no-referrer');
  }
  assert.equal(cdnRequests, 0);

  const callsBeforeInvalidRange = fetchDav.mock.callCount();
  const invalidRange = await request(link, { headers: { Range: 'bytes=5-' } });
  assert.equal(invalidRange.status, 416);
  assert.equal(invalidRange.headers.get('Content-Range'), 'bytes */5');
  assert.equal(fetchDav.mock.callCount(), callsBeforeInvalidRange + 1);
  assert.equal(cdnRequests, 0);

  const fullProxy = await request(`${link}&proxy=1`);
  assert.equal(fullProxy.status, 200);
  assert.match(fullProxy.headers.get('Content-Disposition'), /^inline;.*private content\.txt/);
  assert.equal(fullProxy.headers.get('Content-Length'), '5');
  assert.equal(await fullProxy.text(), 'hello');

  url.searchParams.set('proxy', '1');
  const content = await request(`${url.pathname}${url.search}`, { headers: { Range: 'bytes=1-3' } });
  assert.equal(content.status, 206);
  assert.match(content.headers.get('Content-Disposition'), /^attachment;.*private content\.txt/);
  assert.equal(content.headers.get('Content-Length'), '3');
  assert.equal(content.headers.get('Content-Range'), 'bytes 1-3/5');
  assert.equal(content.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal(await content.text(), 'ell');
  assert.equal(cdnRequests, 2);

  redirects = false;
  const autoProxy = await request(link);
  assert.equal(autoProxy.status, 200);
  assert.equal(await autoProxy.text(), 'hello');
  assert.equal(cdnRequests, 2);

  missingFile = true;
  const callsBeforeMissingFile = fetchDav.mock.callCount();
  const missing = await request(link);
  assert.equal(missing.status, 404);
  assert.equal((await missing.json()).error.code, 'file_not_found');
  assert.equal(fetchDav.mock.callCount(), callsBeforeMissingFile + 1);
  assert.deepEqual(davRequests.at(-1), ordinaryGet);

  const callsBeforeExpiry = fetchDav.mock.callCount();
  t.mock.timers.tick(16 * 60 * 1000);
  assert.equal((await request(link)).status, 403);
  assert.equal((await request(`${link}&proxy=1`)).status, 403);
  assert.equal(fetchDav.mock.callCount(), callsBeforeExpiry);
});

test('reuses a verified redirect for a published file and refreshes it on demand or expiry', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { env, store } = sqliteShareFixture(t);
  const sharedId = 'shared.txt';
  const privateId = 'private-only.txt';
  const etag = '"cache-fixture-version"';
  const methods = [];
  let location = downloadUrl;
  mockDav(t, ({ url, method, headers, redirect }) => {
    assert.equal(redirect, 'manual');
    const id = url.pathname.slice(endpoint.pathname.length);
    assert.ok(id === sharedId || id === privateId);
    methods.push({ id, method, ifMatch: headers.get('If-Match') });
    if (method === 'PROPFIND') {
      assert.equal(headers.get('Depth'), '0');
      return propertyResponse(resource(url.pathname, { etag }));
    }
    assert.equal(method, 'GET');
    return new Response(null, { status: 302, headers: { Location: location } });
  });

  const request = (path, options) => app.request(path, options, env);
  const headers = { Authorization: `Bearer ${await signIn()}`, 'Content-Type': 'application/json' };
  const ticketUrl = async (id) => {
    const response = await request(`/api/123pan/files/content-link?${new URLSearchParams({ id })}`, { headers });
    assert.equal(response.status, 200);
    return (await response.json()).url;
  };
  const verifyRedirect = async (path, target = location) => {
    const response = await request(path);
    assert.equal(response.status, 302, path);
    assert.equal(response.headers.get('Location'), target);
  };

  const publish = await request('/api/123pan/files/share-link', {
    method: 'POST', headers, body: JSON.stringify({ id: sharedId }),
  });
  assert.equal(publish.status, 201);
  assert.deepEqual(methods.splice(0), [{ id: sharedId, method: 'PROPFIND', ifMatch: null }]);
  const { url: publicUrl } = await publish.json();
  const privateUrl = await ticketUrl(sharedId);
  await verifyRedirect(privateUrl);
  assert.deepEqual(methods.splice(0), [
    { id: sharedId, method: 'PROPFIND', ifMatch: null },
    { id: sharedId, method: 'GET', ifMatch: etag },
  ]);
  const original = await store.getResource(sharedId);
  assert.ok(original.shareRevision);
  assert.equal(original.redirect.revision, original.shareRevision);
  assert.equal(original.redirect.url, location);
  await verifyRedirect(publicUrl);
  await verifyRedirect(privateUrl);
  assert.deepEqual(methods, []);

  const unsharedUrl = await ticketUrl(privateId);
  await verifyRedirect(unsharedUrl);
  assert.deepEqual(methods.splice(0), [{ id: privateId, method: 'GET', ifMatch: null }]);
  assert.ok((await store.getResource(privateId)).redirect);
  const unpublished = await request(`/123pan/${privateId}`);
  assert.equal(unpublished.status, 404);
  assert.equal((await unpublished.json()).error.code, 'share_not_found');
  assert.deepEqual(methods, []);

  location = `${downloadUrl}&version=refreshed`;
  await verifyRedirect(`${privateUrl}&refresh=1`);
  assert.deepEqual(methods.splice(0), [
    { id: sharedId, method: 'PROPFIND', ifMatch: null },
    { id: sharedId, method: 'GET', ifMatch: etag },
  ]);
  await verifyRedirect(publicUrl);
  assert.deepEqual(methods, []);

  t.mock.timers.tick(16 * 60 * 1000);
  assert.equal((await store.getResource(sharedId)).redirect, undefined);
  location = `${downloadUrl}&version=renewed`;
  await verifyRedirect(publicUrl);
  assert.deepEqual(methods, [
    { id: sharedId, method: 'PROPFIND', ifMatch: null },
    { id: sharedId, method: 'GET', ifMatch: etag },
  ]);
});

test('refreshing one redirect survives unrelated writes but never restores a deleted or replaced file', async (t) => {
  const { env, store } = sqliteShareFixture(t);
  const id = 'a.txt';
  const headers = { Authorization: `Bearer ${await signIn()}` };
  const ticket = await app.request(`/api/123pan/files/content-link?id=${id}`, { headers }, env);
  const { url } = await ticket.json();
  const original = { url: downloadUrl, expiresAt: Date.now() + 60_000, revision: 'v1' };
  const file = { id, revision: 'v1', size: 5 };
  await store.putRedirect(id, await store.getResourceEpoch(), original, file);
  const refreshed = `${downloadUrl}&version=2`;
  const dav = mockDav(t, async ({ url, method }) => {
    if (method === 'PROPFIND') return propertyResponse(resource(url.pathname, { etag: '"v2"' }));
    await store.updateResources(['b.txt'], []);
    return new Response(null, { status: 302, headers: { Location: refreshed } });
  });
  for (const path of [`${url}&refresh=1`, url]) {
    const response = await app.request(path, {}, env);
    assert.equal(response.headers.get('Location'), refreshed);
  }
  assert.equal(dav.mock.callCount(), 2);

  const snapshot = await store.getResource(id);
  await store.updateResources([id], []);
  assert.equal(await store.putRedirect(id, snapshot.epoch, snapshot.redirect, snapshot.file), false);
  assert.equal((await store.getResource(id)).file, undefined);
  const replacement = { ...file, revision: 'v3' };
  await store.updateResources([], [replacement]);
  assert.equal(await store.putRedirect(id, snapshot.epoch, snapshot.redirect, snapshot.file), false);
  assert.deepEqual((await store.getResource(id)).file, replacement);
});

test('protects sync settings, enqueues manual scans and schedules enabled accounts', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { env, storage, store } = sqliteShareFixture(t);
  const paths = [];
  const indexedId = 'nested/indexed.txt';
  const etag = '"nightly-fixture-version"';
  const warmed = [];
  let signedUrl = downloadUrl;
  let partialListing = true;
  const fetchDav = mockDav(t, ({ url, method, headers, redirect }) => {
    if (method === 'GET') {
      assert.equal(url.pathname, `${endpoint.pathname}${indexedId}`);
      assert.equal(redirect, 'manual');
      assert.equal(headers.get('If-Match'), etag);
      warmed.push(signedUrl);
      return new Response(null, { status: 302, headers: { Location: signedUrl } });
    }
    assert.equal(method, 'PROPFIND');
    assert.equal(headers.get('Depth'), '1');
    paths.push(url.pathname);
    const folderPath = `${endpoint.pathname}nested/`;
    if (url.pathname === endpoint.pathname) {
      return propertyResponse(resource(endpoint.pathname, { folder: true }), resource(folderPath, { folder: true }));
    }
    assert.equal(url.pathname, folderPath);
    const resources = [resource(folderPath, { folder: true }), resource(`${folderPath}indexed.txt`, { etag })];
    if (partialListing) resources.push(resource('/webdav/outside-mount.txt'));
    return propertyResponse(...resources);
  });

  const path = '/api/123pan/settings/sync';
  const request = (options) => app.request(path, options, env);
  const headers = { Authorization: `Bearer ${await signIn()}`, 'Content-Type': 'application/json' };
  const scheduled = () => app.scheduled({ cron: '0 18 * * *', scheduledTime: Date.now(), noRetry() {} }, env);
  for (const method of ['GET', 'PUT', 'POST']) assert.equal((await request({ method })).status, 401);
  for (const method of ['PUT', 'POST']) {
    assert.equal((await request({ method, headers: { ...headers, Origin: 'https://other.example' } })).status, 403);
  }
  const initial = await request({ headers });
  assert.equal(initial.status, 200);
  assert.deepEqual(await initial.json(), { enabled: true, running: false, fileCount: 0, cachedCount: 0 });
  const disabled = await request({ method: 'PUT', headers, body: JSON.stringify({ enabled: false }) });
  assert.equal(disabled.status, 200);
  assert.equal((await disabled.json()).enabled, false);
  await scheduled();
  assert.equal(await storage.getAlarm(), null);

  const stale = { id: 'nested/removed.txt', revision: 'older-version', size: 8 };
  await store.updateResources([], [stale]);
  const manual = await request({ method: 'POST', headers });
  assert.equal(manual.status, 202);
  const running = { enabled: false, running: true, runningMode: 'full' };
  const settings = { ...running, fileCount: 1, cachedCount: 0 };
  assert.deepEqual(await manual.json(), settings);
  const poll = async () => (await app.request(`${path}?poll=1`, { headers }, env)).json();
  const sql = t.mock.method(storage.sql, 'exec');
  assert.deepEqual(await poll(), running);
  for (const call of sql.mock.calls) assert.doesNotMatch(call.arguments[0], /\bpan123_resources\b/i);
  sql.mock.restore();
  assert.deepEqual(await (await request({ headers })).json(), settings);
  assert.ok(await storage.getAlarm());
  assert.deepEqual(paths, []);
  await storage.deleteAlarm();
  await store.alarm();
  assert.deepEqual(paths, [endpoint.pathname, `${endpoint.pathname}nested/`]);
  const partial = await store.getSyncSettings();
  assert.equal(partial.running, false);
  assert.equal(partial.lastSync.status, 'failed');
  assert.equal(partial.lastSync.mode, 'full');
  assert.deepEqual(await poll(), partial);
  assert.deepEqual((await store.getResource(stale.id)).file, stale);
  assert.deepEqual(warmed, []);

  partialListing = false;
  assert.equal((await request({ method: 'POST', headers })).status, 202);
  assert.ok(await storage.getAlarm());
  await storage.deleteAlarm();
  await store.alarm();
  assert.equal((await store.getResource(stale.id)).file, undefined);
  assert.equal(fetchDav.mock.callCount(), 5);
  assert.deepEqual(paths.slice(2), [endpoint.pathname, `${endpoint.pathname}nested/`]);
  assert.deepEqual(warmed, [downloadUrl]);
  assert.equal((await store.getResource(indexedId)).redirect.url, downloadUrl);
  const synced = await request({ headers });
  assert.equal(synced.status, 200);
  const completed = await synced.json();
  assert.deepEqual(completed, {
    enabled: false, running: false, fileCount: 1, cachedCount: 1,
    lastSync: { finishedAt: new Date().toISOString(), status: 'success', mode: 'full' },
  });
  assert.deepEqual(await poll(), completed);

  const enabled = await request({ method: 'PUT', headers, body: JSON.stringify({ enabled: true }) });
  assert.equal(enabled.status, 200);
  assert.equal((await enabled.json()).enabled, true);
  t.mock.timers.tick(16 * 60 * 1000);
  assert.equal((await store.getResource(indexedId)).redirect, undefined);
  signedUrl = `${downloadUrl}&version=nightly`;
  await scheduled();
  assert.ok(await storage.getAlarm());
  const nightly = await store.getSyncSettings();
  assert.equal(nightly.running, true);
  assert.equal(nightly.runningMode, 'full');
  await storage.deleteAlarm();
  await store.alarm();
  assert.deepEqual(warmed, [downloadUrl, signedUrl]);
  assert.equal((await store.getResource(indexedId)).redirect.url, signedUrl);
  assert.equal(fetchDav.mock.callCount(), 8);
});

test('incremental scans warm new or changed files and preserve valid links until a full prune', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const { env, storage, store } = sqliteShareFixture(t);
  let files = { 'changed.txt': 5, 'same.txt': 5, 'removed.txt': 5 };
  const warmed = [];
  const etagFor = (id) => `"${id}-${files[id]}"`;
  const locationFor = (id) => `${downloadUrl}&file=${encodeURIComponent(id)}&size=${files[id]}`;
  const fileResource = (id) => resource(`${endpoint.pathname}${id}`, { size: files[id], etag: etagFor(id) });
  const fetchDav = mockDav(t, ({ url, method, headers, redirect }) => {
    if (url.href === endpoint.href) {
      assert.equal(method, 'PROPFIND');
      assert.equal(headers.get('Depth'), '1');
      return propertyResponse(resource(endpoint.pathname, { folder: true }), ...Object.keys(files).map(fileResource));
    }
    const id = url.pathname.slice(endpoint.pathname.length);
    assert.ok(Object.hasOwn(files, id));
    if (method === 'PROPFIND') {
      assert.equal(headers.get('Depth'), '0');
      return propertyResponse(fileResource(id));
    }
    assert.equal(method, 'GET');
    assert.equal(redirect, 'manual');
    assert.equal(headers.get('If-Match'), etagFor(id));
    warmed.push(id);
    return new Response(null, { status: 302, headers: { Location: locationFor(id) } });
  });

  const path = '/api/123pan/settings/sync';
  const headers = { Authorization: `Bearer ${await signIn()}` };
  async function scan(mode) {
    const response = await app.request(mode ? `${path}?mode=${mode}` : path, { method: 'POST', headers }, env);
    assert.equal(response.status, 202);
    assert.equal((await response.json()).runningMode, mode ?? 'full');
    const running = await app.request(path, { headers }, env);
    assert.equal(running.status, 200);
    assert.equal((await running.json()).runningMode, mode ?? 'full');
    assert.ok(await storage.getAlarm());
    await storage.deleteAlarm();
    await store.alarm();
    const status = await store.getSyncSettings();
    assert.equal(status.running, false);
    assert.equal(status.runningMode, undefined);
    assert.equal(status.lastSync.status, 'success');
    assert.equal(status.lastSync.mode, mode ?? 'full');
    return status;
  }

  const baseline = await scan();
  assert.equal(baseline.cachedCount, 3);
  assert.deepEqual(warmed.splice(0).sort(), Object.keys(files).sort());
  const changedBefore = await store.getResource('changed.txt');
  const sameBefore = await store.getResource('same.txt');
  const removedBefore = await store.getResource('removed.txt');

  files = { 'changed.txt': 9, 'same.txt': 5, 'added.txt': 4 };
  const incremental = await scan('incremental');
  assert.equal(incremental.fileCount, 4);
  assert.equal(incremental.cachedCount, 4);
  assert.deepEqual(warmed.splice(0).sort(), ['added.txt', 'changed.txt']);
  const changed = await store.getResource('changed.txt');
  assert.equal(changed.file.size, 9);
  assert.notEqual(changed.file.revision, changedBefore.file.revision);
  assert.equal(changed.redirect.url, locationFor('changed.txt'));
  assert.notEqual(changed.redirect.url, changedBefore.redirect.url);
  assert.equal(changed.redirect.revision, changed.file.revision);
  const same = await store.getResource('same.txt');
  assert.deepEqual(same.file, sameBefore.file);
  assert.deepEqual(same.redirect, sameBefore.redirect);
  const removed = await store.getResource('removed.txt');
  assert.deepEqual(removed.file, removedBefore.file);
  assert.deepEqual(removed.redirect, removedBefore.redirect);
  const added = await store.getResource('added.txt');
  assert.equal(added.file.size, 4);
  assert.equal(added.redirect.url, locationFor('added.txt'));

  const full = await scan();
  assert.equal(full.fileCount, 3);
  assert.equal(full.cachedCount, 3);
  assert.deepEqual(warmed, []);
  assert.equal((await store.getResource('removed.txt')).file, undefined);
  assert.equal((await store.getResource('removed.txt')).redirect, undefined);
  assert.deepEqual((await store.getResource('same.txt')).redirect, sameBefore.redirect);
  assert.equal(fetchDav.mock.callCount(), 8);

  const published = await app.request('/api/123pan/files/share-link', {
    method: 'POST', headers: { ...headers, 'Content-Type': 'application/json' },
    body: JSON.stringify({ id: 'changed.txt' }),
  }, env);
  assert.equal(published.status, 201);
  const { url: shareLink } = await published.json();
  const issued = await app.request('/api/123pan/files/content-link?id=changed.txt', { headers }, env);
  assert.equal(issued.status, 200);
  const { url: privateLink } = await issued.json();
  const callsAfterPublish = fetchDav.mock.callCount();
  for (const url of [privateLink, `${privateLink}&download=1`, shareLink]) {
    const response = await app.request(url, {}, env);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('Location'), changed.redirect.url);
  }
  assert.equal(fetchDav.mock.callCount(), callsAfterPublish);
});

test('sync keeps successful warmups when other DAV files offer no approved redirect', async (t) => {
  const { env, storage, store } = sqliteShareFixture(t);
  const ids = ['without-tag.txt', 'forbidden.txt', 'body-only.txt'];
  const etag = '"prewarm-fixture-version"';
  const requests = [];
  let bodyReads = 0;
  let bodyCanceled = false;
  mockDav(t, ({ url, method, headers, redirect }) => {
    const id = url.pathname.slice(endpoint.pathname.length);
    requests.push(`${method} ${id}`);
    assert.equal(redirect, 'manual');
    if (!id) {
      assert.equal(method, 'PROPFIND');
      assert.equal(headers.get('Depth'), '1');
      return propertyResponse(resource(endpoint.pathname, { folder: true }), ...ids.map((file) =>
        resource(`${endpoint.pathname}${file}`, { etag: file === 'without-tag.txt' ? undefined : etag })));
    }
    assert.ok(ids.includes(id));
    if (method === 'PROPFIND') {
      assert.equal(id, 'without-tag.txt');
      assert.equal(headers.get('Depth'), '0');
      return propertyResponse(resource(url.pathname));
    }
    assert.equal(method, 'GET');
    assert.equal(headers.get('If-Match'), id === 'without-tag.txt' ? null : etag);
    if (id === 'without-tag.txt') {
      return new Response(null, { status: 302, headers: { Location: downloadUrl } });
    }
    if (id === 'forbidden.txt') return new Response(null, { status: 403 });
    return new Response(new ReadableStream({
      pull(controller) {
        bodyReads += 1;
        controller.enqueue(new TextEncoder().encode('hello'));
        controller.close();
      },
      cancel() { bodyCanceled = true; },
    }, { highWaterMark: 0 }), { headers: { 'Content-Length': '5' } });
  });

  const headers = { Authorization: `Bearer ${await signIn()}` };
  const started = await app.request('/api/123pan/settings/sync', { method: 'POST', headers }, env);
  assert.equal(started.status, 202);
  assert.ok(await storage.getAlarm());
  await storage.deleteAlarm();
  await store.alarm();
  const status = await store.getSyncSettings();
  assert.equal(status.running, false);
  assert.equal(status.fileCount, 3);
  assert.equal(status.cachedCount, 1);
  assert.equal(status.lastSync.status, 'partial');
  assert.equal(status.lastSync.mode, 'full');
  assert.ok(status.lastSync.message);
  assert.equal((await store.getResource('without-tag.txt')).redirect.url, downloadUrl);
  assert.equal((await store.getResource('forbidden.txt')).redirect, undefined);
  assert.equal((await store.getResource('body-only.txt')).redirect, undefined);
  assert.deepEqual(requests.sort(), [
    'GET body-only.txt', 'GET forbidden.txt', 'GET without-tag.txt', 'PROPFIND ', 'PROPFIND without-tag.txt',
  ]);
  assert.equal(bodyReads, 0);
  assert.equal(bodyCanceled, true);
});

test('adds the scan mode column while preserving existing synchronization settings and history', async (t) => {
  const previous = { finishedAt: '2026-03-10T03:00:00.000Z', status: 'success' };
  const { env, store } = sqliteShareFixture(t, (database) => {
    database.exec(`CREATE TABLE pan123_resource_state (
      id INTEGER PRIMARY KEY CHECK (id = 1), epoch INTEGER NOT NULL DEFAULT 0,
      sync_enabled INTEGER NOT NULL DEFAULT 1, scan_id INTEGER NOT NULL DEFAULT 0,
      scan_start_epoch INTEGER, last_sync TEXT
    )`);
    database.prepare(`INSERT INTO pan123_resource_state (id, epoch, sync_enabled, scan_id, last_sync)
      VALUES (1, 7, 0, 2, ?)`).run(JSON.stringify(previous));
  });
  const old = await store.getSyncSettings();
  assert.equal(old.enabled, false);
  assert.equal(old.running, false);
  assert.equal(old.lastSync.finishedAt, previous.finishedAt);
  assert.equal(old.lastSync.status, previous.status);
  assert.equal(await store.getResourceEpoch(), 7);

  const headers = { Authorization: `Bearer ${await signIn()}` };
  const started = await app.request('/api/123pan/settings/sync?mode=incremental', { method: 'POST', headers }, env);
  assert.equal(started.status, 202);
  assert.equal((await started.json()).runningMode, 'incremental');
});

test('only published paths permanently redirect to the approved 123 cloud download', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const id = '资料 & 附件/封面 100%.txt';
  const encodedPath = id.split('/').map(encodeURIComponent).join('/');
  const expectedPath = `/123pan/${encodedPath}`;
  const davPath = `${endpoint.pathname}${encodedPath}`;
  const etag = '"share-fixture-version"';
  let location = downloadUrl;
  let size = 5;
  const fetchDav = mockDav(t, ({ url, method, headers, redirect }) => {
    assert.equal(url.pathname, davPath);
    assert.equal(redirect, 'manual');
    if (method === 'PROPFIND') {
      assert.equal(headers.get('Depth'), '0');
      return propertyResponse(resource(davPath, { size, etag }));
    }
    assert.equal(method, 'GET');
    assert.equal(headers.get('If-Match'), etag);
    return new Response(null, { status: 302, headers: { Location: location } });
  });

  const { env: baseEnv, store } = sqliteShareFixture(t);
  const env = {
    ...baseEnv,
    PAN123_WEBDAV_USERNAME: ` ${workerEnv.PAN123_WEBDAV_USERNAME} `,
  };
  const request = (path, options) => app.request(path, options, env);

  const path = '/api/123pan/files/share-link';
  const input = {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ id }),
  };
  assert.equal((await request(path, input)).status, 401);
  const authorization = { Authorization: `Bearer ${await signIn()}` };
  const authenticated = { ...input, headers: { ...input.headers, ...authorization } };
  const crossOrigin = await request(path, {
    ...authenticated,
    headers: { ...authenticated.headers, Origin: 'https://other.example' },
  });
  assert.equal(crossOrigin.status, 403);
  const privateLink = await request(`/api/123pan/files/content-link?${new URLSearchParams({ id })}`, {
    headers: authorization,
  });
  assert.equal(privateLink.status, 200);
  const unpublished = await request(expectedPath);
  assert.equal(unpublished.status, 404);
  assert.equal((await unpublished.json()).error.code, 'share_not_found');
  assert.equal(await store.getRevision(id), undefined);
  assert.equal(fetchDav.mock.callCount(), 0);

  const result = await request(path, authenticated);
  assert.equal(result.status, 201);
  assert.deepEqual(await result.json(), { url: expectedPath });
  assert.equal(typeof await store.getRevision(id), 'string');
  const callsAfterPublication = fetchDav.mock.callCount();
  assert.equal(callsAfterPublication, 1);

  const unsharedSibling = await request(`${expectedPath}.different`);
  assert.equal(unsharedSibling.status, 404);
  assert.equal((await unsharedSibling.json()).error.code, 'share_not_found');
  assert.equal(fetchDav.mock.callCount(), callsAfterPublication);

  const redirect = await request(expectedPath);
  assert.equal(redirect.status, 302);
  assert.equal(redirect.headers.get('Location'), downloadUrl);
  assert.ok(redirect.headers.get('Cache-Control').split(/,\s*/).includes('no-store'));
  assert.equal(redirect.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal(fetchDav.mock.callCount(), callsAfterPublication + 2);

  t.mock.timers.tick(30 * 24 * 60 * 60 * 1000);
  const permanent = await request(expectedPath);
  assert.equal(permanent.status, 302);
  assert.equal(permanent.headers.get('Location'), downloadUrl);

  location = 'https://edge.pd1.cjjd19.com.other.example/unsigned';
  const blocked = await request(`${expectedPath}?refresh=1`);
  assert.equal(blocked.status, 503);
  assert.equal(blocked.headers.get('Location'), null);

  const callsBeforeChange = fetchDav.mock.callCount();
  size += 1;
  location = downloadUrl;
  const changed = await request(expectedPath);
  assert.equal(changed.status, 403);
  assert.equal((await changed.json()).error.code, 'share_file_changed');
  assert.equal(fetchDav.mock.callCount(), callsBeforeChange + 1);
});

test('serves the 123 cloud home and guide as app pages and reserves the top-level guide path', async (t) => {
  const id = 'folder/guide';
  const davPath = `${endpoint.pathname}${id}`;
  const fetchDav = mockDav(t, ({ url, method, headers }) => {
    assert.equal(url.pathname, davPath);
    if (method === 'PROPFIND') {
      assert.equal(headers.get('Depth'), '0');
      return propertyResponse(resource(davPath));
    }
    assert.equal(method, 'GET');
    return new Response(null, { status: 302, headers: { Location: downloadUrl } });
  });
  const html = '<!doctype html><title>File Hub</title><div id="root"></div>';
  const assetFetch = t.mock.fn(async () => new Response(html, { headers: { 'Content-Type': 'text/html' } }));
  const { env: baseEnv, store } = sqliteShareFixture(t);
  const getByName = t.mock.fn(baseEnv.PAN123_SHARES.getByName);
  const env = { ...baseEnv, ASSETS: { fetch: assetFetch }, PAN123_SHARES: { getByName } };
  const request = (path, options) => app.request(path, options, env);

  const pages = ['/123pan', '/123pan/', '/123pan/guide', '/123pan/guide/', '/123pan/GuIdE', '/123pan/GUIDE/'];
  for (const path of pages) {
    const page = await request(path, { headers: { Accept: 'text/html' } });
    assert.equal(page.status, 200, path);
    assert.equal(page.headers.get('Content-Type'), 'text/html');
    assert.equal(await page.text(), html);
  }
  assert.equal(assetFetch.mock.callCount(), pages.length);
  assert.equal(getByName.mock.callCount(), 0);
  assert.equal(fetchDav.mock.callCount(), 0);

  const headers = { Authorization: `Bearer ${await signIn()}`, 'Content-Type': 'application/json' };
  const publish = (fileId) => request('/api/123pan/files/share-link', {
    method: 'POST', headers, body: JSON.stringify({ id: fileId }),
  });
  for (const reservedId of ['guide', 'GuIdE', 'GUIDE']) {
    const reserved = await publish(reservedId);
    assert.equal(reserved.status, 409);
    assert.equal((await reserved.json()).error.code, 'share_path_reserved');
    assert.equal(await store.getRevision(reservedId), undefined);
  }
  assert.equal(fetchDav.mock.callCount(), 0);

  const published = await publish(id);
  assert.equal(published.status, 201);
  const { url } = await published.json();
  assert.equal(url, '/123pan/folder/guide');
  const downloaded = await request(url);
  assert.equal(downloaded.status, 302);
  assert.equal(downloaded.headers.get('Location'), downloadUrl);
});

test('enables guest upload and deletion independently for R2 and 123 cloud', async (t) => {
  const { env: baseEnv, store } = sqliteShareFixture(t);
  const file = 'guest.txt';
  const davPath = `${endpoint.pathname}${file}`;
  let etag = '"guest-fixture-version"';
  let uploaded = false;
  let locatorAvailable = true;
  let locatorRequests = 0;
  let publishedRevision;
  const fetchDav = mockDav(t, async ({ url, method, headers, body, redirect }) => {
    if (url.pathname === endpoint.pathname) {
      assert.equal(method, 'PROPFIND');
      return propertyResponse(resource(endpoint.pathname, { folder: true }));
    }
    assert.equal(url.pathname, davPath);
    if (method === 'PROPFIND') {
      assert.equal(headers.get('Depth'), '0');
      return uploaded ? propertyResponse(resource(davPath, { etag })) : new Response(null, { status: 404 });
    }
    if (method === 'PUT') {
      assert.equal(await new Response(body).text(), 'hello');
      assert.equal(headers.get('If-None-Match'), '*');
      uploaded = true;
      return new Response(null, { status: 201 });
    }
    if (method === 'GET') {
      assert.ok(uploaded);
      assert.equal(headers.get('If-Match'), etag);
      assert.equal(redirect, 'manual');
      locatorRequests += 1;
      return locatorAvailable
        ? new Response(null, { status: 302, headers: { Location: downloadUrl } })
        : new Response(null, { status: 503 });
    }
    assert.equal(method, 'DELETE');
    assert.ok(uploaded);
    assert.equal(await store.getRevision(file), publishedRevision);
    uploaded = false;
    return new Response(null, { status: 204 });
  });

  const settings = new Map();
  const r2Deletes = [];
  const env = {
    ...baseEnv,
    FILES: { async delete(id) { r2Deletes.push(id); } },
    GUEST_OPERATIONS: {
      getByName(name) {
        assert.ok(name === 'settings' || name === 'settings:123pan');
        return {
          async getSettings() { return { enabled: settings.get(name) === true }; },
          async setEnabled(enabled) {
            settings.set(name, enabled);
            return { enabled };
          },
        };
      },
    },
  };
  const request = (path, options) => app.request(path, options, env);
  const session = { Authorization: `Bearer ${await signIn()}` };
  const settingsPath = (provider) => `/api/${provider}/settings/guest-operations`;
  const legacyR2Settings = '/api/settings/guest-operations';
  const origin = 'https://guest.example';
  const guestHeaders = { 'Allow-Guest': 'true', Origin: origin, 'Sec-Fetch-Site': 'cross-site' };
  const guestDelete = { method: 'DELETE', headers: guestHeaders };
  const r2File = `/api/r2/files?id=${file}`;
  const davFile = `/api/123pan/files?id=${file}`;

  async function readSettings(path) {
    const response = await request(path, { headers: session });
    assert.equal(response.status, 200);
    return (await response.json()).enabled;
  }

  async function setEnabled(path, enabled) {
    const response = await request(path, {
      method: 'PUT', headers: { ...session, 'Content-Type': 'application/json' },
      body: JSON.stringify({ enabled }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { enabled });
  }

  for (const provider of ['r2', '123pan']) assert.equal(await readSettings(settingsPath(provider)), false);
  for (const path of [r2File, davFile]) {
    const disabled = await request(path, guestDelete);
    assert.equal(disabled.status, 403);
    assert.equal((await disabled.json()).error.code, 'guest_operations_disabled');
  }

  await setEnabled(legacyR2Settings, true);
  assert.deepEqual([...settings], [['settings', true]]);
  assert.equal(await readSettings(settingsPath('r2')), true);
  assert.equal(await readSettings(settingsPath('123pan')), false);
  const r2Deleted = await request(r2File, guestDelete);
  assert.equal(r2Deleted.status, 204);
  assert.equal(r2Deleted.headers.get('Access-Control-Allow-Origin'), '*');
  assert.deepEqual(r2Deletes, [file]);
  assert.equal((await request(davFile, guestDelete)).status, 403);

  await setEnabled(settingsPath('123pan'), true);
  assert.deepEqual([...settings], [['settings', true], ['settings:123pan', true]]);
  await setEnabled(settingsPath('r2'), false);
  assert.deepEqual([...settings], [['settings', false], ['settings:123pan', true]]);
  assert.equal(await readSettings(legacyR2Settings), false);
  assert.equal(await readSettings(settingsPath('123pan')), true);
  assert.equal((await request(r2File, guestDelete)).status, 403);

  const protectedRoutes = [
    ['GET', '/api/123pan/files'],
    ['POST', '/api/123pan/folders'],
    ['DELETE', '/api/123pan/folders?id=folder%2F'],
    ['POST', '/api/123pan/files/share-link'],
    ['GET', settingsPath('123pan')],
    ['PUT', settingsPath('123pan')],
  ];
  for (const [method, path] of protectedRoutes) {
    assert.equal((await request(path, { method, headers: guestHeaders })).status, 401);
  }
  const invalidAuthorization = { ...guestHeaders, Authorization: 'Bearer invalid-token' };
  assert.equal((await request(davFile, { method: 'DELETE', headers: invalidAuthorization })).status, 401);

  const preflight = (method, headers = 'allow-guest, content-type') => request('/api/123pan/files', {
    method: 'OPTIONS',
    headers: { Origin: origin, 'Access-Control-Request-Method': method, 'Access-Control-Request-Headers': headers },
  });
  for (const method of ['POST', 'DELETE']) {
    const allowed = await preflight(method);
    assert.equal(allowed.status, 204);
    assert.equal(allowed.headers.get('Access-Control-Allow-Origin'), '*');
    assert.ok(allowed.headers.get('Access-Control-Allow-Methods').includes(method));
    assert.match(allowed.headers.get('Access-Control-Allow-Headers'), /allow-guest/i);
  }
  assert.equal((await preflight('GET')).status, 403);
  assert.equal((await preflight('POST', 'allow-guest, authorization')).status, 403);
  assert.equal(fetchDav.mock.callCount(), 0);

  const upload = async () => {
    const pending = [];
    const response = await app.request(`/api/123pan/files?name=${file}`, {
      method: 'POST', headers: { ...guestHeaders, 'Content-Type': 'text/plain' }, body: 'hello',
    }, env, { waitUntil(task) { pending.push(task); } });
    await Promise.all(pending);
    return response;
  };
  const put = await upload();
  assert.equal(put.status, 201);
  assert.equal(put.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal((await put.json()).file.id, file);
  assert.ok(uploaded);

  const uploadedResource = await store.getResource(file);
  assert.equal(uploadedResource.file.id, file);
  assert.equal(uploadedResource.redirect.url, downloadUrl);
  assert.equal(uploadedResource.redirect.revision, uploadedResource.file.revision);
  assert.equal(locatorRequests, 1);
  const callsAfterUpload = fetchDav.mock.callCount();
  assert.equal(callsAfterUpload, 5);
  const issued = await request(`/api/123pan/files/content-link?id=${file}`, { headers: session });
  assert.equal(issued.status, 200);
  const { url } = await issued.json();
  for (const path of [url, `${url}&download=1`]) {
    const response = await request(path);
    assert.equal(response.status, 302);
    assert.equal(response.headers.get('Location'), downloadUrl);
  }
  assert.equal(fetchDav.mock.callCount(), callsAfterUpload);

  publishedRevision = uploadedResource.file.revision;
  await store.publish(file, publishedRevision);
  const davDeleted = await request(davFile, guestDelete);
  assert.equal(davDeleted.status, 204);
  assert.equal(davDeleted.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(uploaded, false);
  assert.deepEqual(r2Deletes, [file]);
  const deletedResource = await store.getResource(file);
  assert.equal(deletedResource.shareRevision, undefined);
  assert.equal(deletedResource.file, undefined);
  assert.equal(deletedResource.redirect, undefined);
  const callsAfterDelete = fetchDav.mock.callCount();
  const oldShare = await request(`/123pan/${encodeURIComponent(file)}`);
  assert.equal(oldShare.status, 404);
  assert.equal((await oldShare.json()).error.code, 'share_not_found');
  assert.equal(fetchDav.mock.callCount(), callsAfterDelete);

  locatorAvailable = false;
  etag = null;
  assert.equal((await upload()).status, 201);
  // Without a strong ETag the background warmup checks the revision once more.
  assert.equal(fetchDav.mock.callCount() - callsAfterDelete, 6);
  assert.equal(locatorRequests, 2);
  const withoutRedirect = await store.getResource(file);
  assert.equal(withoutRedirect.file.id, file);
  assert.equal(withoutRedirect.redirect, undefined);
  assert.equal(withoutRedirect.shareRevision, undefined);

  await setEnabled(settingsPath('123pan'), false);
  assert.equal((await request(davFile, guestDelete)).status, 403);
});

test('rename and move warm the destination and remove the old 123 cloud cache and share', async (t) => {
  const { env, store } = sqliteShareFixture(t);
  const targetFolder = 'target/';
  const files = new Set(['original.txt']);
  const etag = '"relocation-fixture-version"';
  const locations = (id) => `${downloadUrl}&file=${encodeURIComponent(id)}`;
  const locatorRequests = [];
  const fetchDav = mockDav(t, ({ url, method, headers, redirect }) => {
    assert.ok(url.pathname.startsWith(endpoint.pathname));
    const id = url.pathname.slice(endpoint.pathname.length);
    if (method === 'PROPFIND') {
      assert.equal(headers.get('Depth'), '0');
      const folder = id === '' || id === targetFolder;
      return folder || files.has(id)
        ? propertyResponse(resource(url.pathname, { folder, etag: folder ? undefined : etag }))
        : new Response(null, { status: 404 });
    }
    assert.ok(files.has(id));
    if (method === 'GET') {
      assert.equal(headers.get('If-Match'), etag);
      assert.equal(redirect, 'manual');
      locatorRequests.push(id);
      return new Response(null, { status: 302, headers: { Location: locations(id) } });
    }
    assert.equal(method, 'MOVE');
    assert.equal(headers.get('Overwrite'), 'F');
    const destination = new URL(headers.get('Destination'));
    assert.equal(destination.origin, endpoint.origin);
    assert.ok(destination.pathname.startsWith(endpoint.pathname));
    files.delete(id);
    files.add(destination.pathname.slice(endpoint.pathname.length));
    return new Response(null, { status: 201 });
  });

  const headers = { Authorization: `Bearer ${await signIn()}`, 'Content-Type': 'application/json' };
  const post = (action, body) => app.request(`/api/123pan/files/${action}`, {
    method: 'POST', headers, body: JSON.stringify(body),
  }, env);
  const operations = [
    { action: 'rename', input: { id: 'original.txt', name: 'renamed.txt' }, destination: 'renamed.txt' },
    { action: 'move', input: { id: 'renamed.txt', folder: targetFolder }, destination: `${targetFolder}renamed.txt` },
  ];
  for (const { action, input, destination } of operations) {
    const published = await post('share-link', { id: input.id });
    assert.equal(published.status, 201);
    const { url: oldShare } = await published.json();
    assert.equal((await app.request(oldShare, {}, env)).status, 302);
    assert.equal((await store.getResource(input.id)).redirect.url, locations(input.id));

    const relocated = await post(action, input);
    assert.equal(relocated.status, 200);
    assert.equal((await relocated.json()).file.id, destination);
    const old = await store.getResource(input.id);
    assert.equal(old.file, undefined);
    assert.equal(old.redirect, undefined);
    assert.equal(old.shareRevision, undefined);
    const next = await store.getResource(destination);
    assert.equal(next.file.id, destination);
    assert.equal(next.redirect.url, locations(destination));
    assert.equal(next.redirect.revision, next.file.revision);

    const afterRelocation = fetchDav.mock.callCount();
    const missing = await app.request(oldShare, {}, env);
    assert.equal(missing.status, 404);
    assert.equal((await missing.json()).error.code, 'share_not_found');
    const issued = await app.request(`/api/123pan/files/content-link?${new URLSearchParams({ id: destination })}`, { headers }, env);
    assert.equal(issued.status, 200);
    const { url } = await issued.json();
    const download = await app.request(`${url}&download=1`, {}, env);
    assert.equal(download.status, 302);
    assert.equal(download.headers.get('Location'), locations(destination));
    assert.equal(fetchDav.mock.callCount(), afterRelocation);
  }
  assert.deepEqual(locatorRequests, ['original.txt', 'renamed.txt', 'target/renamed.txt']);
});
