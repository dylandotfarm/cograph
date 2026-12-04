/**
 * `npm test` gives each test 30 seconds. A test that renders frames or runs
 * ffmpeg takes this longer timeout. On CI, a render test takes about three
 * times as long as on a laptop.
 */
export const RENDERS = { timeout: 120_000 };
