import { parse } from '/vendor/csv-parse.js'

const ui = Object.fromEntries([...document.querySelectorAll('[id]')].map(element => [element.id, element]))
const files = [
  { input: ui.chargersFile, label: ui.chargersFileName, preview: ui.chargersPreview, count: ui.chargersPreviewCount, reading: ui.chargersReading, title: 'ทะเบียนตู้ชาร์จ' },
  { input: ui.loadPatternFile, label: ui.loadPatternFileName, preview: ui.loadPreview, count: ui.loadPreviewCount, reading: ui.loadReading, title: 'โหลดตามเวลา' },
]
let busy = false
let statusVersion = 0

for (const key of ['transformerMva', 'limitPercent']) {
  ui[key].value = localStorage.getItem(key) || ui[key].value
  ui[key].addEventListener('invalid', () => { ui[key].closest('details').open = true })
}
for (const item of files) {
  item.input.addEventListener('change', () => preview(item))
}
ui.uploadForm.addEventListener('submit', save)
ui.clearButton.addEventListener('click', clear)
refreshDatasetStatus()

function setMessage(message, type = '') {
  ui.uploadMessage.className = 'message ' + type
  ui.uploadMessage.textContent = message
}

function syncControls() {
  ui.saveButton.disabled = busy || !files.every(item => item.ready)
  ui.clearButton.disabled = busy
  for (const item of files) item.input.disabled = busy
  ui.uploadForm.setAttribute('aria-busy', String(busy))
}

async function refreshDatasetStatus() {
  const version = ++statusVersion
  let message
  try {
    const response = await fetch('/api/upload/status')
    if (!response.ok) throw Error()
    const data = await response.json()
    message = !data.configured ? 'ยังไม่ได้เชื่อมต่อ Supabase' :
      data.chargerCount || data.loadPatternCount ?
        `ชุดที่ใช้อยู่ · ตู้ ${data.chargerCount} ขนาด · โหลด ${data.loadPatternCount} ช่วงเวลา` : 'ฐานข้อมูลยังไม่มีชุดข้อมูล'
  } catch {
    message = 'อ่านสถานะชุดข้อมูลจากฐานข้อมูลไม่ได้'
  }
  if (version === statusVersion) ui.datasetStatus.textContent = message
}

async function preview(item) {
  const file = item.input.files[0]
  item.ready = false
  item.error = ''
  item.label.textContent = file?.name || 'ยังไม่ได้เลือกไฟล์'
  item.count.textContent = file ? 'กำลังอ่าน' : 'รอไฟล์'
  item.reading.hidden = true
  emptyPreview(item, file ? 'กำลังอ่านไฟล์…' : 'เลือกไฟล์เพื่อดูข้อมูล')
  ui.openDashboard.hidden = true
  syncControls()
  try {
    if (file) {
      if (!/\.csv$/i.test(file.name)) throw Error('กรุณาบันทึกจาก Excel เป็น CSV UTF-8 ก่อนเลือกไฟล์')
      if (file.size > 1024 * 1024) throw Error('ไฟล์มีขนาดเกิน 1 MB')
      const source = await file.text()
      if (item.input.files[0] !== file) return
      let rows
      try {
        rows = parse(source, { bom: true, trim: true, skip_empty_lines: true })
      } catch {
        throw Error('อ่าน CSV ไม่ได้ ตรวจเครื่องหมายคั่นและจำนวนคอลัมน์ในแต่ละแถว')
      }
      if (rows.length < 2) throw Error('ต้องมีหัวตารางและข้อมูลอย่างน้อย 1 แถว')
      item.preview.replaceChildren(makeTable(rows))
      const isRegistry = item.input === ui.chargersFile
      item.count.textContent = (rows.length - 1).toLocaleString('th-TH') + (isRegistry ? ' แถวทะเบียน' : ' ช่วงเวลา')
      const reading = explainFirstRow(rows, isRegistry)
      item.reading.textContent = reading
      item.reading.hidden = !reading
      item.ready = true
    }
  } catch (error) {
    if (item.input.files[0] !== file) return
    item.count.textContent = 'อ่านไฟล์ไม่ได้'
    item.error = error.message
    emptyPreview(item, error.message)
  }
  syncControls()
  const problem = files.find(entry => entry.error)
  const missing = files.filter(entry => !entry.ready).map(entry => entry.title)
  if (problem) setMessage(problem.title + ' · ' + problem.error, 'error')
  else if (missing.length) setMessage('รอไฟล์' + missing.join('และ'))
  else setMessage('อ่านครบทั้งสองไฟล์แล้ว ตรวจตารางก่อนกดบันทึก')
}

function explainFirstRow([headers, first], isRegistry) {
  const row = Object.fromEntries(headers.map((key, index) => [key, first[index]]))
  if (isRegistry) {
    const rating = row.charger_kW ?? row.charger_kw ?? row.kw
    const units = row.total_units ?? row.totalUnits ?? row.units
    if (!rating || !units) return ''
    return `แถวแรก · ตู้พิกัด ${rating} kW ต่อเครื่อง ติดตั้งรวม ${units} ตู้`
  }
  const time = row.time ?? row.time_slot
  if (!time || !row.base_load_percent) return ''
  const active = headers.flatMap(key => {
    const match = /^active_(\d+(?:\.\d+)?)kW$/.exec(key)
    return match ? [`${match[1]} kW จำนวน ${row[key] || '0'} ตู้`] : []
  })
  const charging = active.length ? ' · ตู้ที่กำลังชาร์จ ' + active.join(', ') : ''
  return `แถวแรก · เวลา ${time} โหลดพื้นฐานใช้ ${row.base_load_percent}% ของพิกัดหม้อแปลง${charging}`
}

function emptyPreview(item, message) {
  const note = document.createElement('p')
  note.className = 'preview-empty'
  note.textContent = message
  item.preview.replaceChildren(note)
}

function makeTable([headers, ...records]) {
  const table = document.createElement('table')
  const header = table.createTHead().insertRow()
  const labels = { charger_kW: 'พิกัดตู้ (kW)', total_units: 'จำนวนตู้ติดตั้ง', time: 'เวลาโหลด (น.)', base_load_percent: 'โหลดพื้นฐาน (% พิกัดหม้อแปลง)' }
  for (const value of headers) {
    const cell = document.createElement('th')
    cell.scope = 'col'
    const active = /^active_(\d+(?:\.\d+)?)kW$/.exec(value)
    const label = Object.hasOwn(labels, value) ? labels[value] : active && `ตู้ ${active[1]} kW ที่กำลังชาร์จ`
    cell.textContent = label || value
    if (label) {
      const key = document.createElement('small')
      key.textContent = value
      cell.append(key)
    }
    header.append(cell)
  }
  const body = table.createTBody()
  for (const values of records) {
    const row = body.insertRow()
    for (const value of values) row.insertCell().textContent = value
  }
  return table
}

async function save(event) {
  event.preventDefault()
  if (busy || !files.every(item => item.ready)) return
  const body = new FormData(ui.uploadForm)
  busy = true
  syncControls()
  setMessage('กำลังตรวจและบันทึกข้อมูล…')
  ui.openDashboard.hidden = true
  try {
    const response = await fetch('/api/upload/dataset', { method: 'POST', body })
    const data = await response.json()
    if (!response.ok) throw Error(data.message || 'บันทึกไม่สำเร็จ')
    for (const key of ['transformerMva', 'limitPercent']) localStorage.setItem(key, ui[key].value)
    setMessage(`บันทึกตู้ ${data.saved.chargers} ขนาด และโหลด ${data.saved.loadPatterns} ช่วงเวลาแล้ว`, 'ok')
    ui.openDashboard.hidden = false
  } catch (error) {
    setMessage(error.message, 'error')
  } finally {
    busy = false
    syncControls()
    refreshDatasetStatus()
  }
}

async function clear() {
  if (busy || !confirm('ลบทะเบียนตู้และข้อมูลโหลดทั้งหมดใน Supabase หรือไม่?')) return
  busy = true
  syncControls()
  ui.openDashboard.hidden = true
  try {
    const response = await fetch('/api/upload/dataset', { method: 'DELETE' })
    const data = await response.json()
    if (!response.ok) throw Error(data.message || 'ล้างข้อมูลไม่สำเร็จ')
    setMessage(data.message, 'ok')
  } catch (error) {
    setMessage(error.message, 'error')
  } finally {
    busy = false
    syncControls()
    refreshDatasetStatus()
  }
}
