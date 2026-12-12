export function computeAdler32(arrayBuffer) {
    let a = 1;
    let b = 0;
    const MOD = 65521;
    const bytes = arrayBuffer instanceof Uint8Array
        ? arrayBuffer
        : new Uint8Array(arrayBuffer);

    for (let i = 0; i < bytes.length; i++) {
        a = (a + bytes[i]) % MOD;
        b = (b + a) % MOD;
    }

    return ((b << 16) | a) >>> 0;
}
