import { expect, test } from 'bun:test'
import { actualVersionSummary, type MediaSpecs } from './actual-version'
import { audioTrackLabel, audioTracksFromStreams, filenameAudioMatch, mainAudioTrack, selectAudioTrack } from './audio-tracks'
import { mediaSpecsFromProbe } from './gvs-record'

const video = { codec_type: 'video', codec_name: 'hevc', width: 3840, height: 2160, avg_frame_rate: '50/1', color_transfer: 'arib-std-b67' }
const ddp = (patch: Record<string, unknown> = {}) => ({ codec_type: 'audio', codec_name: 'eac3', channels: 2, disposition: { default: 0 }, ...patch })
const aac = (patch: Record<string, unknown> = {}) => ({ codec_type: 'audio', codec_name: 'aac', channels: 2, disposition: { default: 0 }, ...patch })
const probe = (...audio: unknown[]) => mediaSpecsFromProbe(JSON.stringify({ streams: [video, ...audio] }))

test('同规格多语音轨无唯一默认轨时按同规格归一，优先默认轨', () => {
  const both = probe(ddp({ tags: { language: 'chi' } }), ddp({ tags: { language: 'yue' } }))
  expect(both.audio).toMatchObject({ status: 'confirmed', codec: 'eac3', channels: 2, evidence: 'uniform_tracks', index: 0 })
  expect(both.audio?.tracks?.map(t => t.language)).toEqual(['chi', 'yue'])
  // 两条都标 default 时同样按规格一致确认。
  const defaults = probe(ddp({ disposition: { default: 1 } }), ddp({ disposition: { default: 1 } }))
  expect(defaults.audio).toMatchObject({ status: 'confirmed', evidence: 'uniform_tracks' })
})

test('解说、口述影像与听障辅助轨不参与主音轨判定', () => {
  expect(probe(ddp(), aac({ disposition: { comment: 1 } })).audio).toMatchObject({ status: 'confirmed', codec: 'eac3', evidence: 'main_track' })
  expect(probe(aac({ tags: { title: 'Director Commentary' } }), ddp()).audio).toMatchObject({ codec: 'eac3', index: 1, evidence: 'main_track' })
  expect(probe(ddp({ disposition: { visual_impaired: 1 } }), aac({ tags: { TITLE: '导评' } }), ddp({ channels: 6 })).audio)
    .toMatchObject({ codec: 'eac3', channels: 6, index: 2 })
  // 主轨里只有一条 default（另一条 default 是解说轨）时确认该主轨。
  expect(probe(ddp({ disposition: { default: 1, comment: 1 } }), aac({ disposition: { default: 1 } }), ddp({ channels: 6 })).audio)
    .toMatchObject({ codec: 'aac', evidence: 'container' })
})

test('不同规格且无唯一默认轨保留全部候选，不猜测', () => {
  const media = probe(ddp({ tags: { language: 'chi' } }), aac({ tags: { language: 'eng' } }))
  expect(media.audio?.status).toBe('ambiguous')
  expect(media.audio?.tracks?.map(audioTrackLabel)).toEqual(['#1 DDP 2.0 chi', '#2 AAC 2.0 eng'])
  // MP4 不采信 FFmpeg 推断的 default，但仍可按同规格归一。
  expect(mainAudioTrack(audioTracksFromStreams([ddp({ disposition: { default: 1 } }), aac()]), { defaults: false })).toBeUndefined()
  expect(mainAudioTrack(audioTracksFromStreams([ddp(), ddp()]), { defaults: false })?.evidence).toBe('uniform_tracks')
  // 编码或声道未知的轨不能参与同规格判定。
  expect(probe(ddp({ channels: undefined }), ddp({ channels: undefined })).audio?.status).toBe('ambiguous')
})

test('Atmos 与 DTS:X 作为不同规格识别', () => {
  const tracks = audioTracksFromStreams([
    ddp({ channels: 6, profile: 'Dolby Digital Plus + Dolby Atmos' }), ddp({ channels: 6 }),
    { codec_type: 'audio', codec_name: 'dts', profile: 'DTS-HD MA + DTS:X', channels: 8 },
  ])
  expect(tracks.map(t => [t.codec, t.atmos ?? false])).toEqual([['eac3', true], ['eac3', false], ['dtsx', false]])
  expect(mainAudioTrack(tracks)).toBeUndefined()
})

test('文件名声明唯一命中一种规格时消歧，人工指定只接受规格完整的候选', () => {
  const media = probe(ddp(), aac(), ddp()) as MediaSpecs
  expect(media.audio?.status).toBe('ambiguous')
  expect(filenameAudioMatch(media, { audio: 'DDP', channels: 2 })?.audio).toMatchObject({ status: 'confirmed', codec: 'eac3', evidence: 'filename_match' })
  expect(filenameAudioMatch(media, { audio: 'DDP', channels: 6 })).toBeUndefined()
  expect(filenameAudioMatch(media, { audio: 'TRUEHD' })).toBeUndefined()
  expect(filenameAudioMatch(media, {})).toBeUndefined()
  expect(selectAudioTrack(media, 1)?.audio).toMatchObject({ status: 'confirmed', codec: 'aac', index: 1, evidence: 'user_selected' })
  expect(selectAudioTrack(media, 9)).toBeUndefined()
})

test('实测摘要显示音轨：已确认、多音轨候选与无音轨', () => {
  const file = { size: 19_928_000_000 }
  expect(actualVersionSummary({ media: probe(ddp(), ddp()), file })).toBe('3840×2160 · HEVC · 50fps · HLG · DDP 2.0 · 18.6 GB')
  expect(actualVersionSummary({ media: probe(ddp(), aac()), file })).toBe('3840×2160 · HEVC · 50fps · HLG · 多音轨（#1 DDP 2.0 / #2 AAC 2.0） · 18.6 GB')
  expect(actualVersionSummary({ media: probe(), file })).toBe('3840×2160 · HEVC · 50fps · HLG · 无音轨 · 18.6 GB')
})
