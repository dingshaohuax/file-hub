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
const downloadUrl = 'https://edge.pd1.cjjd19.com/signed/download?signature=fixture';
const modifiedAt = 'Tue, 10 Mar 2026 03:00:00 GMT';

function adapter() {
  return new Pan123WebDav(new URL(endpoint), 'fixture-user', 'fixture-password');
}

function resource(href, { folder = false, size = 5 } = {}) {
  return `<d:response>
    <d:href>${href}</d:href>
    <d:propstat>
      <d:prop>
        <d:resourcetype>${folder ? '<d:collection/>' : ''}</d:resourcetype>
        <d:getlastmodified>${modifiedAt}</d:getlastmodified>
        <d:getcontentlength>${size}</d:getcontentlength>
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
    if (allowDownloadRedirect && url.href === downloadUrl) {
      assert.equal(headers.get('Authorization'), null);
    } else {
      assert.equal(url.origin, endpoint.origin);
      assert.equal(headers.get('Authorization'), `Basic ${btoa('fixture-user:fixture-password')}`);
    }
    return respond({ url, method, headers, body });
  });
}

test('mounts only file-hub for base and explicit folder URLs, and decodes names once', async (t) => {
  const filename = '合同 100%.txt';
  const encodedFile = `${endpoint.pathname}${encodeURIComponent(filename)}`;
  const folderName = '报价 & 备注';
  const escapedFolder = `${endpoint.pathname}${encodeURIComponent(folderName).replace('%26', '&amp;')}/`;
  mockDav(t, ({ url, method, headers }) => {
    assert.equal(method, 'PROPFIND');
    assert.equal(headers.get('Depth'), '1');
    assert.equal(url.pathname.replace(/\/$/, ''), endpoint.pathname.slice(0, -1));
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

  for (const path of ['/webdav', '/webdav/', '/webdav/file-hub', '/webdav/file-hub/']) {
    const storage = createPan123Storage({ ...davCredentials, PAN123_WEBDAV_URL: new URL(path, endpoint).href });
    assert.ok(storage);
    const page = await storage.list('');
    assert.deepEqual(page.files, [{ id: filename, name: filename, size: 5, uploadedAt: new Date(modifiedAt).toISOString() }]);
    assert.deepEqual(page.folders, [{ id: `${folderName}/`, name: folderName }]);
  }
  assert.equal(createPan123Storage({
    ...davCredentials,
    PAN123_WEBDAV_URL: new URL('/webdav/another-folder/', endpoint).href,
  }), undefined);
});

test('rejects absolute IDs and dot traversal without sending a DAV request', async (t) => {
  const fetchDav = mockDav(t, () => assert.fail('invalid ID reached the DAV server'));
  const storage = createPan123Storage({ ...davCredentials, PAN123_WEBDAV_URL: endpoint.href });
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

test('requires a session to issue a link and scopes the resulting ticket to one file', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const filename = 'private content.txt';
  const davRoot = new URL('/webdav/', endpoint);
  const filePath = `${endpoint.pathname}${encodeURIComponent(filename)}`;
  const fetchDav = mockDav(t, ({ url, method, headers }) => {
    assert.equal(url.pathname, filePath);
    if (method === 'PROPFIND') return propertyResponse(resource(filePath));
    assert.equal(method, 'GET');
    assert.equal(headers.get('Range'), 'bytes=1-3');
    return new Response('ell', {
      status: 206,
      headers: { 'Content-Range': 'bytes 1-3/5', 'Content-Length': '3', 'Content-Type': 'text/plain' },
    });
  });
  const env = {
    ...davCredentials,
    FILE_HUB_PASSWORD: 'fixture-login',
    FILE_HUB_SESSION_SECRET: 'fixture-independent-session-signing-value',
    PAN123_WEBDAV_URL: davRoot.href,
  };
  const request = (path, options) => app.request(path, options, env);
  const linkEndpoint = `/api/123pan/files/content-link?${new URLSearchParams({ id: filename })}`;

  const unauthenticated = await request(linkEndpoint);
  assert.equal(unauthenticated.status, 401);
  assert.equal((await request('/private-content/123pan')).status, 403);
  assert.equal((await request('/api/123pan/files?id=other.txt', {
    method: 'DELETE', headers: { 'Allow-Guest': 'true' },
  })).status, 401);

  const login = await request('/api/login', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ password: env.FILE_HUB_PASSWORD }),
  });
  assert.equal(login.status, 200);
  const { token } = await login.json();
  const session = { headers: { Authorization: `Bearer ${token}` } };
  const providerList = await request('/api/providers', session);
  assert.equal(providerList.status, 200);
  const { providers } = await providerList.json();
  const privateProvider = providers.find(({ id }) => id === '123pan');
  assert.equal(privateProvider.available, true);
  assert.equal(privateProvider.privateContent, true);
  assert.equal(privateProvider.rootName, 'file-hub');
  const unconfigured = await app.request('/api/providers', session, { ...env, PAN123_WEBDAV_PASSWORD: '' });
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

  url.searchParams.set('id', 'other.txt');
  url.searchParams.set('download', '1');
  const content = await request(`${url.pathname}${url.search}`, { headers: { Range: 'bytes=1-3' } });
  assert.equal(content.status, 206);
  assert.match(content.headers.get('Content-Disposition'), /^attachment;.*private content\.txt/);
  assert.equal(content.headers.get('Content-Length'), '3');
  assert.equal(content.headers.get('Content-Range'), 'bytes 1-3/5');
  assert.equal(content.headers.get('Referrer-Policy'), 'no-referrer');
  assert.equal(await content.text(), 'ell');

  t.mock.timers.tick(16 * 60 * 1000);
  assert.equal((await request(link)).status, 403);
  assert.equal(fetchDav.mock.callCount(), 2);
});
