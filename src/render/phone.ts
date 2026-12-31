import * as THREE from 'three';

/**
 * Whether this visit uses the phone copies: the packed room, the smaller baked light and fewer pixels. Every
 * device steered with a finger does, and `?phone=1` or `?phone=0` in the address forces either.
 */
export function wantsPhoneCopies(search: string, coarsePointer: boolean): boolean {
  const forced = new URLSearchParams(search).get('phone');
  return forced === '1' || (forced !== '0' && coarsePointer);
}

/** Where the phone copy of a file sits: next to the original. */
export function phoneCopy(url: string): string {
  return url.replace(/\.(\w+)$/, '.phone.$1');
}

/** Shadow map resolution per side for the directional sun light: 1024 on phones, 2048 on desktop. */
export function sunShadowMapSize(phone: boolean): number {
  return phone ? 1024 : 2048;
}

/**
 * Glass that bends what is behind it makes the whole room be drawn a second time, with four samples a pixel. In the
 * loft that is one lamp shade and two camera lenses, so on phones they are plain see-through glass.
 */
export function plainGlass(root: THREE.Object3D): void {
  root.traverse((o) => {
    const material = (o as THREE.Mesh).material;
    for (const m of Array.isArray(material) ? material : material ? [material] : []) {
      const glass = m as THREE.MeshPhysicalMaterial;
      if (!glass.isMeshPhysicalMaterial || !(glass.transmission > 0)) continue;
      glass.opacity *= 1 - 0.75 * glass.transmission;
      glass.transmission = 0;
      glass.transparent = true;
      glass.depthWrite = false;
      glass.needsUpdate = true;
    }
  });
}
