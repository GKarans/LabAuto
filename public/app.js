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
