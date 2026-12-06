import { build } from 'esbuild'
import { copyFileSync, cpSync, mkdirSync, readdirSync, rmSync, statSync } from 'node:fs'
import { join } from 'node:path'

const prod = process.argv.includes('--prod')
const test = process.argv.includes('--test')
const out = 'dist'

rmSync(out, { recursive: true, force: true })
mkdirSync(out, { recursive: true })

await build({
  entryPoints: {
    background: 'src/background.ts',
    content: 'src/content.ts',
    offscreen: 'src/offscreen.ts',
  },
  outdir: out,
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'chrome116',
  minify: prod,
  sourcemap: !prod,
  define: { __TEST__: String(test) },
  logLevel: 'info',
})

copyFileSync('src/manifest.json', join(out, 'manifest.json'))
cpSync('src/icons/', join(out, 'icons'), { recursive: true });
copyFileSync('src/offscreen.html', join(out, 'offscreen.html'))

const t = join(out, 'tesseract')
mkdirSync(join(t, 'core'), { recursive: true })
mkdirSync(join(t, 'lang'), { recursive: true })

copyFileSync('node_modules/tesseract.js/dist/worker.min.js', join(t, 'worker.min.js'))

const coreDir = 'node_modules/tesseract.js-core'
const cores = readdirSync(coreDir).filter((f) => /^tesseract-core.*-lstm\.wasm\.js$|^tesseract-core-lstm\.wasm\.js$/.test(f))
if (cores.length !== 3) throw new Error(`Expected 3 LSTM core files, found: ${cores.join(', ')}`)
for (const f of cores) copyFileSync(join(coreDir, f), join(t, 'core', f))

for (const lang of ['eng']) {
  copyFileSync(
    `node_modules/@tesseract.js-data/${lang}/4.0.0_best_int/${lang}.traineddata.gz`,
    join(t, 'lang', `${lang}.traineddata.gz`)
  )
}

const size = (d) => readdirSync(d, { recursive: true }).reduce((s, f) => {
  const p = join(d, f); const st = statSync(p); return s + (st.isFile() ? st.size : 0)
}, 0)
console.log(`\nBuilt ${out}/ (${(size(out) / 1048576).toFixed(1)} MB) – ${prod ? 'production' : 'dev'}`)
