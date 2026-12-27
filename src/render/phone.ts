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
