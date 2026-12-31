import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { drawKey } from '../src/render/warm-up.ts';
import { plainGlass } from '../src/render/phone.ts';

test('one thing stands for all that need the same shader, and for no other', () => {
  const material = new THREE.MeshStandardMaterial();
  const a = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), material);
  const b = new THREE.Mesh(new THREE.BoxGeometry(2, 1, 4), material);
  assert.equal(drawKey(a), drawKey(b));

  const lit = new THREE.Mesh(a.geometry, material);
  lit.receiveShadow = true;
  assert.notEqual(drawKey(a), drawKey(lit));

  const bare = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1).deleteAttribute('uv'), material);
  assert.notEqual(drawKey(a), drawKey(bare));

  const many = new THREE.InstancedMesh(a.geometry, material, 3);
  assert.notEqual(drawKey(a), drawKey(many as never));
});

test('phones get see-through glass that does not draw the room a second time', () => {
  const shade = new THREE.MeshPhysicalMaterial({ transmission: 1, opacity: 1 });
  const wood = new THREE.MeshPhysicalMaterial({ transmission: 0, opacity: 1 });
  const root = new THREE.Group();
  root.add(new THREE.Mesh(new THREE.BoxGeometry(), [shade, wood]), new THREE.Object3D());
  plainGlass(root);
  assert.equal(shade.transmission, 0);
  assert.equal(shade.transparent, true);
  assert.equal(shade.opacity, 0.25);
  assert.equal(wood.transparent, false);
  assert.equal(wood.opacity, 1);
});
