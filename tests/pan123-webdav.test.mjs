// Run with `node --experimental-transform-types --test tests/pan123-webdav.test.mjs`.
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { extname } from 'node:path';
import { test } from 'node:test';

const workerSource = new URL('../src/worker/', import.meta.url).href;
const fileHubConfig = new URL('../file-hub.config.json', import.meta.url).href;
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(workerSource)) {
      // Guest operations are not used in this fixture. Node only needs the class to import the Worker.
      if (specifier === 'cloudflare:workers') {
        return nextResolve('data:text/javascript,export class DurableObject {}', context);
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
const { default: app } = await import('../src/worker/index.ts');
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

  const revisions = new Map();
  const store = {
    async publish(fileId, revision) {
      revisions.set(fileId, revision);
    },
    async getRevision(fileId) {
      return revisions.get(fileId) ?? null;
    },
  };
  const env = {
    ...workerEnv,
    PAN123_WEBDAV_USERNAME: ` ${workerEnv.PAN123_WEBDAV_USERNAME} `,
    PAN123_SHARES: {
      getByName(username) {
        assert.equal(username, workerEnv.PAN123_WEBDAV_USERNAME);
        return store;
      },
    },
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
  assert.equal(revisions.size, 0);
  assert.equal(fetchDav.mock.callCount(), 0);

  const result = await request(path, authenticated);
  assert.equal(result.status, 201);
  assert.deepEqual(await result.json(), { url: expectedPath });
  assert.equal(revisions.size, 1);
  assert.equal(typeof revisions.get(id), 'string');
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
  const blocked = await request(expectedPath);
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
  const revisions = new Map();
  const getByName = t.mock.fn(() => ({
    async publish(fileId, revision) { revisions.set(fileId, revision); },
    async getRevision(fileId) { return revisions.get(fileId) ?? null; },
  }));
  const env = { ...workerEnv, ASSETS: { fetch: assetFetch }, PAN123_SHARES: { getByName } };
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
  }
  assert.equal(revisions.size, 0);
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
  const file = 'guest.txt';
  const davPath = `${endpoint.pathname}${file}`;
  let uploaded = false;
  let publishedRevision = null;
  const fetchDav = mockDav(t, async ({ url, method, headers, body }) => {
    if (url.pathname === endpoint.pathname) {
      assert.equal(method, 'PROPFIND');
      return propertyResponse(resource(endpoint.pathname, { folder: true }));
    }
    assert.equal(url.pathname, davPath);
    if (method === 'PROPFIND') {
      assert.equal(headers.get('Depth'), '0');
      return uploaded ? propertyResponse(resource(davPath)) : new Response(null, { status: 404 });
    }
    if (method === 'PUT') {
      assert.equal(await new Response(body).text(), 'hello');
      assert.equal(headers.get('If-None-Match'), '*');
      uploaded = true;
      return new Response(null, { status: 201 });
    }
    assert.equal(method, 'DELETE');
    assert.ok(uploaded);
    assert.equal(publishedRevision, 'fixture-revision');
    uploaded = false;
    return new Response(null, { status: 204 });
  });

  const settings = new Map();
  const r2Deletes = [];
  const env = {
    ...workerEnv,
    FILES: { async delete(id) { r2Deletes.push(id); } },
    PAN123_SHARES: {
      getByName(username) {
        assert.equal(username, workerEnv.PAN123_WEBDAV_USERNAME);
        return {
          async getRevision(id) {
            assert.equal(id, file);
            return publishedRevision;
          },
          async revoke(id, revision) {
            assert.equal(id, file);
            assert.equal(revision, publishedRevision);
            assert.equal(uploaded, false);
            publishedRevision = null;
          },
        };
      },
    },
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

  const put = await request(`/api/123pan/files?name=${file}`, {
    method: 'POST', headers: { ...guestHeaders, 'Content-Type': 'text/plain' }, body: 'hello',
  });
  assert.equal(put.status, 201);
  assert.equal(put.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal((await put.json()).file.id, file);
  assert.ok(uploaded);

  publishedRevision = 'fixture-revision';
  const davDeleted = await request(davFile, guestDelete);
  assert.equal(davDeleted.status, 204);
  assert.equal(davDeleted.headers.get('Access-Control-Allow-Origin'), '*');
  assert.equal(uploaded, false);
  assert.deepEqual(r2Deletes, [file]);
  const callsAfterDelete = fetchDav.mock.callCount();
  const oldShare = await request(`/123pan/${encodeURIComponent(file)}`);
  assert.equal(oldShare.status, 404);
  assert.equal((await oldShare.json()).error.code, 'share_not_found');
  assert.equal(fetchDav.mock.callCount(), callsAfterDelete);

  await setEnabled(settingsPath('123pan'), false);
  assert.equal((await request(davFile, guestDelete)).status, 403);
});
