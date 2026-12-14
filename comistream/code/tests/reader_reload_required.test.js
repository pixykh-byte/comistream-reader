const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const { preloadSource } = require('./precache_fixture');

const source = fs.readFileSync(require.resolve('../comistream.js'), 'utf8');

// PreCache.checkErrorImage だけを、fetch と開き直し処理を差し替えて動かすルン。
function setup(headerValue) {
  const requests = [];
  let reopened = 0;
  const context = vm.createContext({
    URL, document: { baseURI: 'https://reader.test/', hidden: false }, size: 'FULL', averagePageKBytes: 800,
    performance: { now: () => 0 }, setTimeout: () => 0, clearTimeout() {}, Image: class {},
    fetch: (url, options) => {
      requests.push({ url, options });
      return Promise.resolve({ headers: { get: name => (name === 'X-Comistream-Page-Error' ? headerValue : null) } });
    },
  });
  context.window = { handleReaderReloadRequired: () => { reopened++; } };
  vm.runInContext(preloadSource + '\nthis.cache = new PreCache();', context);
  return { cache: context.cache, requests, reopened: () => reopened };
}

const settle = () => new Promise(resolve => setImmediate(resolve));

test('a 620x877 error image marked reload reopens the book; other errors do not', async () => {
  for (const [header, expected] of [['reload', 1], ['broken', 0], ['too-large', 0], [null, 0]]) {
    const { cache, requests, reopened } = setup(header);
    cache.checkErrorImage('https://reader.test/image?page=3', { naturalWidth: 620, naturalHeight: 877 });
    await settle();
    assert.equal(requests.length, 1);
    assert.equal(requests[0].options.method, 'HEAD');
    assert.equal(requests[0].options.cache, 'no-store');
    assert.equal(reopened(), expected, String(header));
  }
});

test('ordinary page sizes are not checked, failed loads are checked', async () => {
  const normal = setup('reload');
  normal.cache.checkErrorImage('https://reader.test/image?page=1', { naturalWidth: 800, naturalHeight: 1200 });
  await settle();
  assert.equal(normal.requests.length, 0);
  const failed = setup('reload');
  failed.cache.checkErrorImage('https://reader.test/image?page=1', null);
  await settle();
  assert.equal(failed.requests.length, 1);
  assert.equal(failed.reopened(), 1);
});

test('reopening is limited to once a minute per book', () => {
  const body = source.slice(source.indexOf('function handleReaderReloadRequired()'), source.indexOf('// 同じフォルダの次の本を開くルン'));
  const store = new Map();
  let now = 1000000, navigations = 0;
  const context = vm.createContext({
    baseFile: 'Book 01.cbz', location: { href: 'https://reader.test/cgi-bin/comistream.php?file=a&mode=open' },
    Date: { now: () => now }, debugLog() {}, toNextBook: async () => { navigations++; },
    sessionStorage: { getItem: key => store.get(key) ?? null, setItem: (key, value) => store.set(key, value) },
  });
  vm.runInContext(body, context);
  context.handleReaderReloadRequired();
  context.handleReaderReloadRequired();
  assert.equal(navigations, 1);
  now += 60001;
  context.handleReaderReloadRequired();
  assert.equal(navigations, 2);
});
