import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'
import { calculate } from '../src/services/calculation.service.js'

function dashboard(responses = [], ChartImplementation = null) {
  const requests = []
  const html = fs.readFileSync(new URL('../src/public/dashboard.html', import.meta.url), 'utf8')
  const elements = Object.fromEntries([...html.matchAll(/id="([^"]+)"/g)].map(([, id]) => [id, { id, textContent: '', innerHTML: '', style: {}, value: '', handlers: {}, reportValidity: () => true, addEventListener(event, fn) { this.handlers[event] = fn } }]))
  for (const [id, value] of Object.entries({ transformerMva: '50', limitPercent: '80', powerFactor: '0.9', speed: '400' })) elements[id].value = value
  const speedSelect = html.match(/<select[^>]*id="speed"[^>]*>(.*?)<\/select>/s)[1]
  elements.speed.options = Array.from(speedSelect.matchAll(/<option value="(\d+)"/g), match => ({value: match[1]}))
  const events = {}
  let chart
  const context = vm.createContext({
    window: { matchMedia: () => ({ matches: false }) },
    document: { querySelectorAll: () => Object.values(elements) }, localStorage: { getItem: () => null, setItem() {} },
    io: () => ({ on(name, fn) { events[name] = fn } }),
    Chart: class {
      constructor(element, config) {
        if (ChartImplementation) { chart = new ChartImplementation(element, config); return chart }
        this.data = config.data; chart = this
      }
      getDatasetMeta(i) { return { data: this.data.datasets[i].data.map((y, x) => ({ x, y })) } }
      update() {}
    },
    fetch: async (url, options) => { requests.push({url,body:options?.body ? JSON.parse(options.body) : null}); return { ok: true, json: async () => responses.shift() || ({ status: 'reset' }) } },
  })
  vm.runInContext(fs.readFileSync(new URL('../src/public/js/dashboard.js', import.meta.url), 'utf8'), context)
  return { elements, events, requests, get chart() { return chart } }
}
const snapshot = (base, small, large, index = 1) => ({ ...calculate({ time_slot: '18:55', base_load_percent: base, charger_data: { active_50kW: small, active_150kW: large } }), index, totalRecords: 288 })

test('dashboard separates initial, final, reduced and remaining; chart uses controlled EV', async () => {
  const ui = dashboard([{status:'started'}])
  await ui.elements.playButton.handlers.click()
  const data = snapshot(74.88, 84, 53)
  ui.events['simulation:update'](data)
  assert.match(ui.elements.controlTitle.textContent, /โหลดอยู่ในขีดจำกัด/)
  assert.match(ui.elements.chargerRows.innerHTML, /9.48/)
  assert.match(ui.elements.chargerRows.innerHTML, /24.45/)
  assert.match(ui.elements.chargerRows.innerHTML, /83.7%/)
  assert.match(ui.elements.chargerRows.innerHTML, /16.3%/)
  assert.equal(ui.elements.evBudget.textContent, '2,304 kW')
  assert.equal(ui.chart.data.datasets[1].data[0].y, data.adjusted_ev_load_kVA / data.transformer_kVA * 100)
})
test('limited state reports residual; reset clears metrics and chart; inactive shows no allocation', async () => {
  const ui = dashboard([{status:'started'},{status:'reset'},{status:'started'}])
  await ui.elements.playButton.handlers.click()
  ui.events['simulation:update'](snapshot(77.88, 68, 43))
  assert.match(ui.elements.controlTitle.textContent, /ยังเกิน/)
  assert.match(ui.elements.controlDescription.textContent, /420 kVA/)
  assert.match(ui.elements.controlDescription.textContent, /378 kW/)
  await ui.elements.resetButton.handlers.click()
  assert.equal(ui.elements.totalLoad.textContent, '0 kVA')
  assert.equal(ui.elements.timeSlot.textContent, '--:--')
  assert.equal(ui.chart.data.labels.length, 0)
  await ui.elements.playButton.handlers.click()
  ui.events['simulation:update'](snapshot(35, 4, 0, 0))
  assert.match(ui.elements.chargerRows.innerHTML, /ไม่มีรถชาร์จ/)
  assert.doesNotMatch(ui.elements.chargerRows.innerHTML, /ถึงขั้นต่ำ/)
})

test('base-only overload is not described as chargers hitting their minimum', async () => {
  const ui = dashboard([{status:'started'}])
  await ui.elements.playButton.handlers.click()
  ui.events['simulation:update'](snapshot(85, 0, 0))
  assert.equal(ui.elements.controlTitle.textContent, 'โหลดพื้นฐานเกินขีดจำกัด')
  assert.match(ui.elements.controlDescription.textContent, /แม้ไม่มี EV/)
})

const stateResponse = { running: false, config: { transformer_mva: 50, limit_percent: 80, power_factor: .9 }, intervalMs: 400, availableTimes: ['00:00','12:30','18:35','20:55'] }
test('chosen time is sent to start; preview uses seek; pause and resume do not jump back', async () => {
  const ui = dashboard([stateResponse, {status:'started'}, {status:'paused'}, {status:'started'}, {status:'paused'}])
  await ui.events.connect()
  ui.elements.startTime.value = '18:35'
  ui.elements.startTime.handlers.change()
  await ui.elements.playButton.handlers.click()
  assert.equal(ui.requests.at(-1).body.start_time, '18:35')
  ui.events['simulation:update']({ ...snapshot(74.38,80,51,223), time:'18:35', running:true })
  await ui.elements.pauseButton.handlers.click()
  await ui.elements.playButton.handlers.click()
  assert.equal(ui.requests.at(-1).body.start_time, undefined)
  const count = ui.requests.length
  await ui.elements.jump2055.handlers.click()
  assert.equal(ui.requests.length, count)
  await ui.elements.seekButton.handlers.click()
  assert.equal(ui.requests.at(-1).url, '/api/simulation/seek')
  assert.equal(ui.requests.at(-1).body.start_time, '20:55')
})
test('fast playback sends 200 ms and restores the selected speed when following a run', async () => {
  const ui = dashboard([{status:'started'}, {...stateResponse, running:true, intervalMs:200}])
  assert.ok(ui.elements.speed.options.some(option => option.value === '200'))
  ui.elements.speed.value = '200'
  await ui.elements.playButton.handlers.click()
  assert.equal(ui.requests.at(-1).body.interval_ms, 200)
  ui.elements.speed.value = '2000'
  await ui.events.connect()
  assert.equal(ui.elements.speed.value, '200')
})

test('seek begins the live chart at the chosen time and stays paused', async () => {
  const ui = dashboard([{status:'started'}])
  await ui.elements.playButton.handlers.click()
  const before = { ...snapshot(35,4,0,0), time:'00:00' }
  const chosen = { ...snapshot(74.38,80,51,223), time:'18:35', runStartIndex:223, chartHistory:[before], running:false }
  ui.events['simulation:update'](chosen)
  assert.equal(ui.elements.playbackState.textContent, 'พักอยู่')
  assert.deepEqual(Array.from(ui.chart.data.labels), ['18:35'])
  assert.equal(ui.elements.chartRange.textContent, '18:35 – 18:35 · % พิกัด')
})
test('time picker and shortcuts disable when the dataset is empty', async () => {
  const ui = dashboard([{...stateResponse, availableTimes:[]}])
  await ui.events.connect()
  assert.equal(ui.elements.seekButton.disabled, true)
  assert.equal(ui.elements.playButton.disabled, true)
  assert.equal(ui.elements.jump1835.disabled, true)
})
test('reconnecting after a server restart clears results that no longer exist', async () => {
  const ui = dashboard([{status:'started'},stateResponse])
  await ui.elements.playButton.handlers.click()
  ui.events['simulation:update'](snapshot(74.38,80,51,223))
  await ui.events.connect()
  assert.equal(ui.elements.timeSlot.textContent, '--:--')
  assert.equal(ui.elements.totalLoad.textContent, '0 kVA')
  assert.equal(ui.chart.data.labels.length, 0)
})

// Use the installed Chart.js engine with a no-op drawing surface and controlled
// frame clock: geometry/stacking/animations are real, raster drawing is not needed.
function animatedChart() {
  let now = 1000
  let frames = []
  const runtime = vm.createContext({
    window: { requestAnimationFrame: fn => { frames.push(fn) } },
    Date: class extends Date { static now() { return now } },
  })
  vm.runInContext(fs.readFileSync(new URL('../node_modules/chart.js/dist/chart.umd.js', import.meta.url), 'utf8'), runtime)
  const Chart = runtime.Chart
  class FramePlatform extends Chart.BasicPlatform { updateConfig() {} }
  const canvas = { width: 800, height: 400 }
  const drawnLimits = []
  let start
  const context = new Proxy({ canvas,
    moveTo(x, y) { start = { x, y } },
    lineTo(x, y) { if (this.strokeStyle === '#ff9e92' && start) drawnLimits.push([start.x, start.y, x, y]) },
    measureText: text => ({ width: String(text).length * 6 }), getLineDash: () => [] }, {
    get: (target, key) => key in target ? target[key] : () => {},
  })
  canvas.getContext = () => context
  return {
    drawnLimits,
    Chart: class {
      constructor(_element, config) {
        return new Chart(canvas, { ...config, platform: FramePlatform, options: { ...config.options, responsive: false } })
      }
    },
    frame() { now += 16; const pending = frames; frames = []; pending.forEach(fn => fn()) },
  }
}
test('the load limit spans the day before, during and after playback and follows input', async () => {
  const engine = animatedChart()
  const ui = dashboard([{status:'started'},{status:'reset'}], engine.Chart)
  function checkLine(percent) {
    engine.drawnLimits.length = 0
    ui.chart.draw()
    const { left, right } = ui.chart.chartArea
    const y = ui.chart.scales.y.getPixelForValue(percent)
    assert.ok(engine.drawnLimits.some(line => line[0] === left && line[1] === y && line[2] === right && line[3] === y))
  }
  checkLine(80)
  ui.elements.limitPercent.value = 65
  ui.elements.limitPercent.handlers.input()
  checkLine(65)
  await ui.elements.playButton.handlers.click()
  ui.events['simulation:update'](snapshot(35,8,0))
  checkLine(65)
  assert.equal(ui.chart.data.datasets.length, 3)
  await ui.elements.resetButton.handlers.click()
  checkLine(65)
  ui.chart.destroy()
})

test('new load points animate from the previous endpoint on a fixed time axis', async () => {
  const engine = animatedChart()
  const ui = dashboard([{status:'started'}], engine.Chart)
  await ui.elements.playButton.handlers.click()
  const first = { ...snapshot(75, 80, 50, 0), time: '21:50', running: true }
  const second = { ...snapshot(74, 80, 50, 1), time: '21:55', running: true, chartHistory: [first] }
  ui.events['simulation:update'](second)
  const axis = ui.chart.scales.x
  assert.deepEqual([axis.min, axis.max], [0, 1440])
  assert.equal(axis.getPixelForValue(720), (axis.left + axis.right) / 2)
  const firstX = ui.chart.getDatasetMeta(0).data[0].x
  assert.equal(firstX, axis.getPixelForValue(21 * 60 + 50))
  const lastX = ui.chart.getDatasetMeta(0).data.at(-1).x
  const prior = ui.chart.data.datasets.map((_d, i) => ui.chart.getDatasetMeta(i).data.at(-1).y)
  const next = { ...snapshot(65, 60, 40, 2), time: '22:00', running: true }
  ui.events['simulation:update'](next)
  for (let frame = 0; frame < 16; frame++) {
    engine.frame()
    ui.chart.data.datasets.forEach((_dataset, i) => {
      const tail = ui.chart.getDatasetMeta(i).data.at(-1)
      const finalY = tail.getProps(['y'], true).y
      assert.ok(tail.y >= Math.min(prior[i], finalY) - .001 && tail.y <= Math.max(prior[i], finalY) + .001,
        `dataset ${i}, frame ${frame}: tail must stay between its previous and next values`)
    })
    const track = ui.chart.getDatasetMeta(0).data
    assert.equal(track[0].x, firstX)
    assert.equal(track[1].x, lastX)
    if (frame === 0) assert.ok(track[2].x > lastX && track[2].x < axis.getPixelForValue(22 * 60))

  }
  ui.chart.destroy()
})
test('opening an idle dashboard does not plot a previous result or another viewer’s stream', async () => {
  const lastResult = snapshot(74.88,84,53)
  const ui = dashboard([{...stateResponse, lastResult}])
  await ui.events.connect()
  ui.events['simulation:update']({...lastResult, running:true})
  assert.deepEqual(Array.from(ui.chart.data.labels), [])
  assert.equal(ui.elements.playLabel.textContent, 'ติดตามรอบที่กำลังรัน')
})
