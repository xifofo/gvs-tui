import { expect, test } from 'bun:test'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { ED2K_CHUNK, Ed2kHasher, Md4, ed2kFile, ed2kLink, hex, md4Backend, md4hex } from './ed2k'

const enc = (s: string) => new TextEncoder().encode(s)
const tsMd4 = () => new Md4()
const rfc1320: [string, string][] = [
  ['', '31d6cfe0d16ae931b73c59d7e0c089c0'],
  ['a', 'bde52cb31de33e46245e05fbdbd6fb24'],
  ['abc', 'a448017aaf21d8525fc10ae87aa6729d'],
  ['message digest', 'd9130a8164549fe818874806e1c7014b'],
  ['abcdefghijklmnopqrstuvwxyz', 'd79e1c308aa5bbcdeea8ed63df412da9'],
  ['12345678901234567890123456789012345678901234567890123456789012345678901234567890', 'e33b4ddc9c38f2199c3e7b164fcc0536'],
]
/** 确定性的非零填充，避免全零数据掩盖字节序错误。 */
const pseudoRandom = (n: number) => {
  const out = new Uint8Array(n)
  let x = 0x9e3779b9
  for (let i = 0; i < n; i++) { x ^= x << 13; x ^= x >>> 17; x ^= x << 5; out[i] = x & 0xff }
  return out
}
const feed = (h: Ed2kHasher, data: Uint8Array, step: number) => {
  for (let i = 0; i < data.length; i += step) h.update(data.subarray(i, i + step))
  return h.digest()
}

test('Bun 走原生 md4，避免静默退回慢的纯 TS 实现', () => {
  expect(md4Backend).toBe('native')
})

test('MD4 matches RFC 1320 test vectors (default and pure TS)', () => {
  for (const [input, want] of rfc1320) {
    expect(md4hex(enc(input))).toBe(want)
    expect(hex(new Md4().update(enc(input)).digest())).toBe(want)
  }
})

test('原生与纯 TS 的 ed2k 结果逐一致：多块、整块、块边界附近与零散切分', () => {
  const data = pseudoRandom(ED2K_CHUNK * 2 + 12345)
  for (const size of [ED2K_CHUNK - 1, ED2K_CHUNK, ED2K_CHUNK + 1, ED2K_CHUNK * 2, data.length]) {
    const part = data.subarray(0, size)
    const want = feed(new Ed2kHasher(tsMd4), part, 1 << 20)
    expect(feed(new Ed2kHasher(), part, 256 * 1024)).toBe(want)
    expect(feed(new Ed2kHasher(), part, 65537)).toBe(want)
  }
})

test('incremental MD4 equals one-shot across odd split points', () => {
  const data = new Uint8Array(1000).map((_, i) => (i * 31) & 0xff)
  const h = new Ed2kHasher()
  for (let i = 0; i < data.length; i += 7) h.update(data.subarray(i, i + 7))
  expect(h.digest()).toBe(md4hex(data))
})

test('ed2k: small file is plain MD4; exact one chunk of zeros uses the eMule empty-tail rule', () => {
  expect(new Ed2kHasher().digest()).toBe('31d6cfe0d16ae931b73c59d7e0c089c0')
  const zeros = new Uint8Array(ED2K_CHUNK)
  // 公认向量：9728000 个 0 字节 → eMule("red") fc21d9af828f92a8df64beac3357425d；单块 MD4("blue") d7def262a127cd79096a108e7a9fc138
  expect(md4hex(zeros)).toBe('d7def262a127cd79096a108e7a9fc138')
  expect(new Ed2kHasher().update(zeros).digest()).toBe('fc21d9af828f92a8df64beac3357425d')
  expect(new Ed2kHasher(tsMd4).update(zeros).digest()).toBe('fc21d9af828f92a8df64beac3357425d')
  // 一块减一字节：不追加空块
  expect(new Ed2kHasher().update(zeros.subarray(1)).digest()).toBe(md4hex(zeros.subarray(1)))
})

test('ed2kFile streams a file and builds the link', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'ed2k-'))
  const p = join(dir, 'ab.mkv')
  writeFileSync(p, 'abc')
  const seen: number[] = []
  const r = await ed2kFile(p, (d) => seen.push(d))
  expect(r.sha1).toBe('A9993E364706816ABA3E25717850C26C9CD0D89D')
  expect(r.file.size).toBe(3)
  expect({ hash: r.hash, size: r.size, link: r.link }).toEqual({ hash: 'a448017aaf21d8525fc10ae87aa6729d', size: 3, link: 'ed2k://|file|ab.mkv|3|A448017AAF21D8525FC10AE87AA6729D|/' })
  expect(seen.at(-1)).toBe(3)
  expect(ed2kLink('x|y', 1, 'ab')).toBe('ed2k://|file|x_y|1|AB|/')
})
