const byId = (id) => document.getElementById(id);

const ui = {
  pinView: byId('pin-view'),
  pinForm: byId('pin-form'),
  pinDescription: byId('pin-description'),
  pin: byId('pin'),
  pinMessage: byId('pin-message'),
  mode: byId('app-mode'),
  appView: byId('app-view'),
  logout: byId('logout'),
  refresh: byId('refresh-data'),
  form: byId('trip-form'),
  car: byId('car'),
  driver: byId('driver'),
  drivers: byId('drivers'),
  date: byId('date'),
  odometer: byId('odometer'),
  previous: byId('previous-odometer'),
  distance: byId('distance'),
  warning: byId('odometer-warning'),
  warningText: byId('odometer-warning-text'),
  confirmation: byId('confirm-odometer'),
  purpose: byId('purpose'),
  purposes: byId('purpose-suggestions'),
  route: byId('route'),
  routes: byId('route-suggestions'),
  fuel: byId('fuel-toggle'),
  fuelFields: byId('fuel-fields'),
  liters: byId('fuel-litres'),
  amount: byId('fuel-net'),
  document: byId('receipt-number'),
  receipt: byId('receipt'),
  camera: byId('receipt-camera'),
  receiptDemo: byId('receipt-demo'),
  receiptPreview: byId('receipt-preview'),
  receiptStatus: byId('receipt-status'),
  privateOpen: byId('private-car-open'),
  privateClose: byId('private-car-close'),
  privatePanel: byId('private-car-panel'),
  simulationStart: byId('simulation-start'),
  simulationConsumption: byId('simulation-consumption'),
  simulationRoutes: byId('simulation-routes'),
  simulationReceipts: byId('simulation-receipts'),
  simulationFiles: byId('simulation-files'),
  simulationExtract: byId('simulation-extract'),
  simulationRun: byId('simulation-run'),
  simulationStatus: byId('simulation-status'),
  simulationResults: byId('simulation-results'),
  simulationHead: byId('simulation-head'),
  simulationTable: byId('simulation-table'),
  simulationDriver: byId('simulation-driver'),
  simulationSave: byId('simulation-save'),
  status: byId('trip-status'),
  save: byId('save-trip'),
  history: byId('history'),
  historyEmpty: byId('history-empty'),
};

const km = new Intl.NumberFormat('lv-LV');
const rigaDate = new Intl.DateTimeFormat('sv-SE', { timeZone: 'Europe/Riga', dateStyle: 'short' });
const displayDate = new Intl.DateTimeFormat('lv-LV', { timeZone: 'UTC', dateStyle: 'medium' });
const longTrip = 1000;
const maxReceiptSize = 12 * 1024 * 1024;

let data;
let submitting = false;
let loadingData = false;
let receiptUrl = '';
let pendingSubmission;
let simulationReceipts = [];
let simulationResult = [];

function showMessage(element, message, tone = 'info') {
  element.textContent = message;
  element.dataset.kind = tone;
  element.hidden = !message;
}

async function request(path, body) {
  const options = { cache: 'no-store' };
  if (body !== undefined) {
    options.method = 'POST';
    options.headers = { 'Content-Type': 'application/json' };
    options.body = JSON.stringify(body);
  }

  let response;
  try {
    response = await fetch(`/api/${path}`, options);
  } catch {
    throw new Error('Savienojums ar LabAuto pārtrūka. Mēģini vēlreiz.');
  }

  const result = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(result.error || 'Neizdevās izpildīt pieprasījumu. Mēģini vēlreiz.');
    error.status = response.status;
    error.code = result.code;
    throw error;
  }
  return result;
}

function showPin(message = '') {
  ui.appView.hidden = true;
  ui.logout.hidden = true;
  ui.pinView.hidden = false;
  ui.pin.value = '';
  showMessage(ui.pinMessage, message, 'error');
  ui.pin.focus();
}

function sessionExpired(error) {
  if (error.status !== 401) return false;
  showPin('Sesija beigusies. Ievadi PIN, lai turpinātu.');
  return true;
}

function selectedVehicle() {
  return data?.vehicles.find(({ id }) => id === ui.car.value);
}

function numberValue(input) {
  const value = input.value.trim().replace(',', '.');
  return /^\d+(?:\.\d+)?$/.test(value) ? Number(value) : NaN;
}

function renderOdometer() {
  const previous = selectedVehicle()?.odometer;
  const value = numberValue(ui.odometer);
  ui.previous.textContent = previous == null ? '—' : `${km.format(previous)} km`;

  const difference = previous == null || !Number.isSafeInteger(value) ? null : value - previous;
  ui.distance.textContent = difference == null ? '—' : `${km.format(difference)} km`;
  ui.distance.dataset.kind = difference < 0 || difference > longTrip ? 'warning' : 'info';

  const warning = difference < 0
    ? 'Beigu odometrs ir mazāks par pēdējo rādījumu. Pārbaudi skaitli vai apstiprini ierakstu labošanai tabulā.'
    : difference > longTrip
      ? 'Nobraukums pārsniedz 1 000 km. Pārbaudi rādījumu un apstiprini, ja tas ir pareizs.'
      : '';
  ui.warning.hidden = !warning;
  ui.warningText.textContent = warning;
  ui.confirmation.required = Boolean(warning);
  if (!warning) ui.confirmation.checked = false;
}

function renderChips(container, field, values = []) {
  container.replaceChildren();
  for (const value of values.slice(0, 6)) {
    const chip = document.createElement('button');
    chip.type = 'button';
    chip.className = 'chip';
    chip.textContent = value;
    chip.setAttribute('aria-pressed', String(field.value.trim() === value));
    chip.addEventListener('click', () => {
      field.value = value;
      field.dispatchEvent(new Event('input'));
      for (const button of container.children) {
        button.setAttribute('aria-pressed', String(button === chip));
      }
    });
    container.append(chip);
  }
  container.hidden = values.length === 0;
}

function renderSuggestions() {
  const driver = ui.driver.value.trim().toLocaleLowerCase('lv');
  const key = data?.drivers.find((name) => name.toLocaleLowerCase('lv') === driver);
  const history = key ? data.history[key] : undefined;
  renderChips(ui.purposes, ui.purpose, history?.purposes);
  renderChips(ui.routes, ui.route, history?.routes);
}

function renderRecent() {
  const recent = data?.recent.slice(0, 5) ?? [];
  ui.history.replaceChildren();
  ui.historyEmpty.hidden = recent.length > 0;
  for (const trip of recent) {
    const entry = document.createElement('li');
    entry.className = 'history-entry';
    const details = document.createElement('div');
    const title = document.createElement('strong');
    title.textContent = trip.route || trip.purpose || trip.vehicle;
    const meta = document.createElement('span');
    const date = new Date(`${trip.date}T00:00:00Z`);
    meta.textContent = [trip.vehicle, trip.driver, Number.isNaN(date.valueOf()) ? '' : displayDate.format(date)]
      .filter(Boolean).join(' · ');
    details.append(title, meta);
    entry.append(details);
    if (Number.isFinite(trip.kilometers)) {
      const distance = document.createElement('span');
      distance.className = 'history-distance';
      distance.textContent = `${km.format(trip.kilometers)} km`;
      entry.append(distance);
    }
    ui.history.append(entry);
  }
}

function renderData() {
  const currentVehicle = ui.car.value;
  ui.car.replaceChildren(new Option('Izvēlies automašīnu', ''));
  for (const vehicle of data.vehicles) ui.car.add(new Option(vehicle.name, vehicle.id));
  if (data.vehicles.some(({ id }) => id === currentVehicle)) ui.car.value = currentVehicle;
  ui.drivers.replaceChildren(...data.drivers.map((name) => {
    const option = document.createElement('option');
    option.value = name;
    return option;
  }));
  renderOdometer();
  renderSuggestions();
  renderRecent();
}

async function refreshData({ announce = false, duringSave = false } = {}) {
  if (loadingData || (submitting && !duringSave)) return;
  loadingData = true;
  ui.refresh.disabled = true;
  ui.save.disabled = true;
  try {
    const old = selectedVehicle();
    data = await request('data');
    const current = selectedVehicle();
    const changed = old && (!current || old.odometer !== current.odometer || old.lastRow !== current.lastRow);
    if (changed) ui.confirmation.checked = false;
    renderData();
    if (changed && !duringSave) {
      showMessage(ui.status, 'Atsvaidzināti auto dati. Pārbaudi pēdējo odometru un aprēķināto nobraukumu.', 'warning');
    } else if (announce) {
      showMessage(ui.status, 'Braucienu dati atsvaidzināti.');
    }
  } catch (error) {
    if (duringSave) throw error;
    if (!sessionExpired(error)) showMessage(ui.status, error.message, 'error');
  } finally {
    loadingData = false;
    ui.refresh.disabled = submitting;
    ui.save.disabled = submitting || !data?.vehicles.length;
  }
}

async function showApp() {
  ui.pinView.hidden = true;
  ui.appView.hidden = false;
  ui.logout.hidden = false;
  if (!ui.date.value) ui.date.value = rigaDate.format(new Date());
  await refreshData();
}

function clearReceipt() {
  if (receiptUrl) URL.revokeObjectURL(receiptUrl);
  receiptUrl = '';
  ui.receiptPreview.removeAttribute('src');
  ui.receiptPreview.hidden = true;
  ui.receipt.value = '';
  ui.camera.value = '';
  showMessage(ui.receiptStatus, '');
}

function updateFuel() {
  ui.fuelFields.hidden = !ui.fuel.checked;
  if (ui.fuelFields instanceof HTMLFieldSetElement) ui.fuelFields.disabled = !ui.fuel.checked;
  for (const field of [ui.liters, ui.amount, ui.document]) field.required = ui.fuel.checked;
  if (ui.fuel.checked) return;
  ui.liters.value = '';
  ui.amount.value = '';
  ui.document.value = '';
  clearReceipt();
}

function previewReceipt(event) {
  const file = event.target.files[0];
  if (!file) return;
  clearReceipt();
  if (!file.type.startsWith('image/') || file.size > maxReceiptSize) {
    showMessage(ui.receiptStatus, 'Izvēlies attēlu līdz 12 MB.', 'error');
    return;
  }
  receiptUrl = URL.createObjectURL(file);
  ui.receiptPreview.src = receiptUrl;
  ui.receiptPreview.hidden = false;
  showMessage(ui.receiptStatus, 'Foto priekšskatījums. Ievadi čeka datus vai izmēģini paraugu.');
}

function validateFuel() {
  if (!ui.fuel.checked) return undefined;
  const liters = numberValue(ui.liters);
  const netAmount = numberValue(ui.amount);
  const document = ui.document.value.trim();
  if (!(liters > 0) || !Number.isFinite(liters) || !Number.isFinite(netAmount) || !document) {
    throw new Error('Ievadi litrus, summu bez PVN un dokumenta numuru.');
  }
  return { liters, netAmount, document };
}

function prepareTrip() {
  const vehicle = selectedVehicle();
  const odometer = numberValue(ui.odometer);
  const driver = ui.driver.value.trim();
  const purpose = ui.purpose.value.trim();
  const route = ui.route.value.trim();
  if (!vehicle || !driver || !purpose || !route || !ui.date.value) {
    throw new Error('Aizpildi automašīnu, šoferi, datumu, brauciena mērķi un maršrutu.');
  }
  if (!Number.isSafeInteger(odometer) || odometer > Number(ui.odometer.max)) {
    throw new Error('Ievadi odometra rādījumu veselos kilometros (0–9 999 999).');
  }
  if (!ui.warning.hidden && !ui.confirmation.checked) {
    ui.confirmation.focus();
    throw new Error('Pārbaudi un apstiprini odometra rādījumu.');
  }
  const entry = {
    vehicleId: vehicle.id,
    date: ui.date.value,
    driver,
    purpose,
    route,
    odometer,
    fuel: validateFuel(),
  };
  const signature = JSON.stringify(entry);
  if (pendingSubmission?.signature !== signature) {
    pendingSubmission = {
      signature,
      payload: {
        ...entry,
        expectedOdometer: vehicle.odometer,
        expectedLastRow: vehicle.lastRow,
        confirmOdometer: ui.confirmation.checked,
        requestId: crypto.randomUUID(),
      },
    };
  }
  return pendingSubmission.payload;
}

function resetAfterSave() {
  ui.date.value = rigaDate.format(new Date());
  ui.odometer.value = '';
  ui.purpose.value = '';
  ui.route.value = '';
  ui.confirmation.checked = false;
  ui.fuel.checked = false;
  pendingSubmission = undefined;
  updateFuel();
  renderOdometer();
  renderSuggestions();
}

function isoFromTimestamp(timestamp) {
  const date = new Date(timestamp);
  return Number.isNaN(date.valueOf()) ? '' : date.toISOString().slice(0, 10);
}

function simulationRouteList() {
  return ui.simulationRoutes.value.split(/\r?\n/u).map((line) => {
    const [purpose, route, distance] = line.split('|').map((part) => part.trim());
    const kilometers = Number(distance?.replace(',', '.'));
    return purpose && route && Number.isFinite(kilometers) && kilometers > 0 ? { purpose, route, kilometers } : null;
  }).filter(Boolean);
}

function renderSimulationReceipts() {
  ui.simulationFiles.textContent = simulationReceipts.length
    ? `${simulationReceipts.length} čeki izvēlēti. Pārbaudi nolasītos laukus pirms simulācijas.`
    : 'Čeki nav izvēlēti.';
  ui.simulationTable.replaceChildren();
  ui.simulationHead.replaceChildren();
  const receiptHead = document.createElement('tr');
  for (const label of ['Datums', 'Litri', 'EUR bez PVN', 'Dokuments Nr.']) { const cell = document.createElement('th'); cell.textContent = label; receiptHead.append(cell); }
  ui.simulationHead.append(receiptHead);
  for (const [index, receipt] of simulationReceipts.entries()) {
    const row = document.createElement('tr');
    const values = [receipt.date, receipt.liters ?? '', receipt.netAmount ?? '', receipt.document ?? ''];
    for (const [fieldIndex, value] of values.entries()) {
      const cell = document.createElement('td');
      if (fieldIndex === 0) {
        const input = document.createElement('input');
        input.type = 'date'; input.value = value; input.dataset.receipt = String(index); input.dataset.field = 'date';
        cell.append(input);
      } else {
        const input = document.createElement('input');
        input.type = fieldIndex === 3 ? 'text' : 'number';
        input.step = '0.01'; input.min = '0'; input.value = value; input.placeholder = fieldIndex === 1 ? 'litri' : fieldIndex === 2 ? 'bez PVN' : 'dokuments';
        input.dataset.receipt = String(index); input.dataset.field = ['date', 'liters', 'netAmount', 'document'][fieldIndex];
        cell.append(input);
      }
      row.append(cell);
    }
    ui.simulationTable.append(row);
  }
  ui.simulationRun.disabled = simulationReceipts.length === 0;
  ui.simulationResults.hidden = simulationReceipts.length === 0;
}

function setSimulationMessage(message, tone = 'info') {
  showMessage(ui.simulationStatus, message, tone);
}

function parseSimulationData() {
  const routes = simulationRouteList();
  const start = Number(ui.simulationStart.value.replace(',', '.'));
  const consumption = Number(ui.simulationConsumption.value.replace(',', '.'));
  if (!(start >= 0) || !(consumption > 0) || routes.length === 0) throw new Error('Ievadi sākuma atlikumu, patēriņu un vismaz vienu derīgu maršrutu.');
  const receipts = simulationReceipts.map((receipt) => ({ ...receipt, liters: Number(receipt.liters), netAmount: Number(receipt.netAmount) }));
  if (receipts.some((receipt) => !receipt.date || !(receipt.liters > 0) || !(receipt.netAmount >= 0) || !receipt.document.trim())) {
    throw new Error('Katram čekam jābūt datumam, litriem, summai bez PVN un dokumenta numuram.');
  }
  return { start, consumption, routes, receipts: receipts.sort((a, b) => a.date.localeCompare(b.date)) };
}

function runSimulation() {
  try {
    const { start, consumption, routes, receipts } = parseSimulationData();
    let balance = start;
    const result = [];
    for (const receipt of receipts) {
      balance += receipt.liters;
      let firstTrip = true;
      while (balance >= Math.min(...routes.map((route) => route.kilometers * consumption / 100))) {
        const possible = routes.filter((route) => route.kilometers * consumption / 100 <= balance + 1e-9);
        if (!possible.length) break;
        const route = possible.reduce((best, candidate) => candidate.kilometers > best.kilometers ? candidate : best);
        const used = route.kilometers * consumption / 100;
        balance = Math.max(0, balance - used);
        result.push({ date: receipt.date, ...route, fuel: firstTrip ? receipt.liters : '', netAmount: firstTrip ? receipt.netAmount : null, balance, document: firstTrip ? receipt.document : '' });
        firstTrip = false;
        if (result.length > 2000) throw new Error('Simulācija pārsniedz 2 000 braucienu robežu.');
        if (balance < Math.min(...routes.map((item) => item.kilometers * consumption / 100))) break;
      }
      if (firstTrip) result.push({ date: receipt.date, purpose: 'Nav pietiekama atlikuma maršrutam', route: '—', kilometers: 0, fuel: receipt.liters, netAmount: receipt.netAmount, balance, document: receipt.document });
    }
    simulationResult = result;
    ui.simulationTable.replaceChildren();
    ui.simulationHead.replaceChildren();
    const resultHead = document.createElement('tr');
    for (const label of ['Datums', 'Mērķis', 'Maršruts', 'Km', 'Degviela, l', 'Degvielas atlikums, l', 'Dokuments']) { const cell = document.createElement('th'); cell.textContent = label; resultHead.append(cell); }
    ui.simulationHead.append(resultHead);
    for (const rowData of result) {
      const row = document.createElement('tr');
      for (const value of [rowData.date, rowData.purpose, rowData.route, rowData.kilometers ? km.format(rowData.kilometers) : '—', rowData.fuel === '' ? '' : km.format(rowData.fuel), km.format(rowData.balance), rowData.document]) {
        const cell = document.createElement('td'); cell.textContent = value; row.append(cell);
      }
      ui.simulationTable.append(row);
    }
    ui.simulationResults.hidden = false;
    ui.simulationSave.hidden = false;
    setSimulationMessage(`Izveidoti ${result.length} simulācijas braucieni. Beigu atlikums: ${km.format(balance)} l.`, 'success');
  } catch (error) { setSimulationMessage(error.message, 'error'); }
}

async function saveSimulation() {
  if (!simulationResult.length) return;
  const driver = ui.simulationDriver.value.trim();
  if (!driver) { setSimulationMessage('Ievadi šofera vārdu pirms saglabāšanas.', 'error'); return; }
  ui.simulationSave.disabled = true;
  try {
    const rows = simulationResult.map((row) => ({ date: row.date, purpose: row.purpose, route: row.route, kilometers: row.kilometers, liters: row.fuel === '' ? null : row.fuel, netAmount: row.fuel === '' ? null : row.netAmount, document: row.document || '' }));
    const result = await request('simulation-save', { vehicleId: 'KZ-8099 (Passat)', driver, rows });
    setSimulationMessage(`${result.count} simulācijas rindas ierakstītas Google Sheet cilnē KZ-8099 (Passat).`, 'success');
    ui.simulationSave.hidden = true;
  } catch (error) { if (!sessionExpired(error)) setSimulationMessage(error.message, 'error'); }
  finally { ui.simulationSave.disabled = false; }
}

async function extractSimulationReceipts() {
  if (!simulationReceipts.length) { setSimulationMessage('Vispirms izvēlies čeku attēlus.', 'error'); return; }
  ui.simulationExtract.disabled = true;
  setSimulationMessage('Nolasu čeku datus…');
  try {
    for (const [index, receipt] of simulationReceipts.entries()) {
      const file = receipt.file;
      const base64 = await new Promise((resolve, reject) => { const reader = new FileReader(); reader.onload = () => resolve(String(reader.result).split(',')[1] ?? ''); reader.onerror = reject; reader.readAsDataURL(file); });
      const extracted = await request('receipt-extract', { image: base64, mimeType: file.type, filename: file.name });
      simulationReceipts[index] = { ...receipt, ...extracted, file };
      renderSimulationReceipts();
      setSimulationMessage(`Nolasīti ${index + 1} no ${simulationReceipts.length} čekiem.`);
    }
    setSimulationMessage('Visi čeki nolasīti. Vari izpildīt simulāciju.', 'success');
  } catch (error) { setSimulationMessage(error.message, 'error'); }
  finally { ui.simulationExtract.disabled = false; }
}

ui.pin.addEventListener('input', () => {
  ui.pin.value = ui.pin.value.replace(/\D/g, '').slice(0, 4);
});

ui.pinForm.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (!/^\d{4}$/.test(ui.pin.value)) {
    showMessage(ui.pinMessage, 'Ievadi četru ciparu PIN.', 'error');
    ui.pin.focus();
    return;
  }
  const button = ui.pinForm.querySelector('button[type="submit"]');
  button.disabled = true;
  showMessage(ui.pinMessage, '');
  try {
    await request('login', { pin: ui.pin.value });
    ui.pin.value = '';
    await showApp();
  } catch (error) {
    showMessage(ui.pinMessage, error.message, 'error');
    ui.pin.select();
  } finally {
    button.disabled = false;
  }
});

ui.logout.addEventListener('click', async () => {
  try {
    await request('logout', {});
    data = undefined;
    ui.form.reset();
    resetAfterSave();
    showMessage(ui.status, '');
    showPin();
  } catch (error) {
    showMessage(ui.status, error.message, 'error');
  }
});

ui.refresh.addEventListener('click', () => refreshData({ announce: true }));
ui.car.addEventListener('change', () => {
  ui.confirmation.checked = false;
  renderOdometer();
  refreshData();
});
ui.driver.addEventListener('input', renderSuggestions);
for (const [field, container] of [[ui.purpose, ui.purposes], [ui.route, ui.routes]]) {
  field.addEventListener('input', () => {
    for (const chip of container.children) {
      chip.setAttribute('aria-pressed', String(chip.textContent === field.value.trim()));
    }
  });
}
ui.odometer.addEventListener('input', () => {
  ui.confirmation.checked = false;
  renderOdometer();
});

ui.fuel.addEventListener('change', updateFuel);
ui.receipt.addEventListener('change', previewReceipt);
ui.camera.addEventListener('change', previewReceipt);
ui.receiptPreview.addEventListener('error', () => {
  clearReceipt();
  showMessage(ui.receiptStatus, 'Šo attēlu nevar parādīt. Vari ievadīt čeka datus manuāli.', 'error');
});
ui.receiptDemo.addEventListener('click', async () => {
  ui.receiptDemo.disabled = true;
  try {
    const receipt = await request('receipt-demo', {});
    if (!ui.fuel.checked || ui.appView.hidden) return;
    ui.liters.value = km.format(receipt.liters);
    ui.amount.value = km.format(receipt.netAmount);
    ui.document.value = receipt.document;
    showMessage(ui.receiptStatus, 'Ievietoti čeka parauga dati. Pārbaudi un labo tos pirms saglabāšanas.');
  } catch (error) {
    if (!sessionExpired(error)) showMessage(ui.receiptStatus, error.message, 'error');
  } finally {
    ui.receiptDemo.disabled = false;
  }
});

ui.form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (submitting || loadingData) return;
  showMessage(ui.status, '');
  let trip;
  try {
    trip = prepareTrip();
  } catch (error) {
    showMessage(ui.status, error.message, 'error');
    return;
  }

  submitting = true;
  ui.form.inert = true;
  ui.save.disabled = true;
  ui.refresh.disabled = true;
  ui.logout.disabled = true;
  try {
    showMessage(ui.status, 'Saglabā braucienu…');
    const result = await request('trips', trip);
    resetAfterSave();
    try {
      await refreshData({ duringSave: true });
      showMessage(ui.status, `Brauciens saglabāts demo tabulas ${result.trip.row}. rindā.`, 'success');
    } catch (error) {
      if (!sessionExpired(error)) {
        showMessage(ui.status, 'Brauciens saglabāts. Atsvaidzini datus pirms nākamā ieraksta.', 'warning');
      }
    }
  } catch (error) {
    if (sessionExpired(error)) return;
    if (error.status && error.status < 500) pendingSubmission = undefined;
    if (error.status === 409) {
      ui.confirmation.checked = false;
      await refreshData({ duringSave: true }).catch(sessionExpired);
    }
    showMessage(ui.status, error.message, error.status === 409 ? 'warning' : 'error');
  } finally {
    submitting = false;
    ui.form.inert = false;
    ui.save.disabled = !data?.vehicles.length;
    ui.refresh.disabled = false;
    ui.logout.disabled = false;
  }
});

ui.privateOpen.addEventListener('click', () => {
  ui.privatePanel.hidden = false;
  ui.privatePanel.scrollIntoView({ behavior: 'smooth', block: 'start' });
});
ui.privateClose.addEventListener('click', () => { ui.privatePanel.hidden = true; });
ui.simulationReceipts.addEventListener('change', () => {
  simulationReceipts = [...ui.simulationReceipts.files].map((file) => ({ file, date: isoFromTimestamp(file.lastModified), liters: '', netAmount: '', document: file.name.replace(/\.[^.]+$/u, '') }));
  ui.simulationResults.hidden = true;
  setSimulationMessage('Čeki ielādēti. Spied “Nolasīt čekus”, lai no attēliem iegūtu laukus.');
  renderSimulationReceipts();
});
ui.simulationExtract.addEventListener('click', extractSimulationReceipts);
ui.simulationRun.addEventListener('click', runSimulation);
ui.simulationSave.addEventListener('click', saveSimulation);
ui.simulationTable.addEventListener('input', (event) => {
  const input = event.target;
  if (!(input instanceof HTMLInputElement) || input.dataset.receipt == null) return;
  const receipt = simulationReceipts[Number(input.dataset.receipt)];
  if (receipt) receipt[input.dataset.field] = input.value;
});

document.addEventListener('visibilitychange', () => {
  if (!document.hidden && !ui.appView.hidden) refreshData();
});

updateFuel();
ui.pinForm.noValidate = true;
ui.form.noValidate = true;
request('session').then(({ authenticated }) => authenticated ? showApp() : showPin())
  .catch((error) => {
    if (error.status !== 404) {
      showPin(error.message);
      return;
    }
    ui.mode.textContent = 'Gaida pieslēgumu';
    ui.pinDescription.textContent = 'Braucienu ievade būs pieejama pēc servera funkciju pieslēgšanas.';
    ui.pinForm.hidden = true;
  });
