import assert from 'node:assert/strict';
import test from 'node:test';
import { followMappedFolder, mappedTrail } from './mapped-navigation.js';
import { loadLayout, storeLayout, rewriteFilePaths } from './layout.js';

const root = { id: 'first', name: '映射盒', kind: 'mapped', folder: 'C:\\根目录', x: 0, y: 0, width: 212, height: 132 };
const child = `${root.folder}\\子 文件夹`;
const deeper = `${child}\\下一级`;

test('映射盒各自保存目录，重启后可点击中间级或直接回根目录', async () => {
  const first = followMappedFolder(followMappedFolder(root, child), deeper);
  const second = { ...root, id: 'second' };
  const data = new Map();
  const storage = { setItem: (key, value) => data.set(key, value), getItem: (key) => data.get(key) ?? null };
  await storeLayout(storage, { panels: [first, second], links: [], groups: {} });
  const { panels: [restored, other] } = loadLayout(storage);
  assert.deepEqual(mappedTrail(restored), [root.folder, child, deeper]);
  assert.deepEqual(mappedTrail(other), [root.folder]);
  assert.deepEqual(mappedTrail(followMappedFolder(restored, child)), [root.folder, child]);
  assert.deepEqual(mappedTrail(followMappedFolder(restored, root.folder)), [root.folder]);
  assert.equal(followMappedFolder(restored, deeper), restored);
  const nextRoot = 'D:\\新目录';
  const moved = rewriteFilePaths({ panels: [restored], links: [], groups: {} }, [[root.folder, nextRoot]]).panels[0];
  assert.deepEqual(mappedTrail(moved), [nextRoot, `${nextRoot}\\子 文件夹`, `${nextRoot}\\子 文件夹\\下一级`]);
});

test('无效的保存位置不影响盒子，且不能借目录层级越出根目录', () => {
  for (const path of [null, 'D:\\外部', `${root.folder}\\..`, `${root.folder}\\隔级\\下一层`]) {
    assert.deepEqual(mappedTrail({ ...root, folderTrail: [root.folder, path] }), [root.folder]);
    assert.equal(followMappedFolder(root, path), root);
  }
  assert.deepEqual(mappedTrail({ ...root, folder: 'D:\\换绑', folderTrail: [root.folder, child] }), ['D:\\换绑']);
  const drive = { ...root, folder: 'C:\\' };
  assert.deepEqual(mappedTrail(followMappedFolder(drive, 'C:\\目录')), ['C:\\', 'C:\\目录']);
});
