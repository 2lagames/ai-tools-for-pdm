const slotsEl = document.getElementById('slots');
const statusEl = document.getElementById('status');
const dateEl = document.getElementById('current-date');
const feedingInfoEl = document.getElementById('feeding-info');
const feedingFormEl = document.getElementById('feeding-form');
const feedingInputEl = document.getElementById('feeding-name');
const feedingAlertEl = document.getElementById('feeding-alert');

let closeOpenForm = null;

const walkDateFormatter = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  day: 'numeric',
  month: 'long',
  year: 'numeric',
});
const feedingDateFormatter = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  day: 'numeric',
  month: 'long',
});
const feedingTimeFormatter = new Intl.DateTimeFormat('ru-RU', {
  timeZone: 'Europe/Moscow',
  hour: '2-digit',
  minute: '2-digit',
});

function el(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text) node.textContent = text;
  return node;
}

function renderDate(state) {
  dateEl.textContent = walkDateFormatter.format(new Date(state.date + 'T12:00:00Z'));
  dateEl.setAttribute('datetime', state.date);
}

function renderFeeding(state) {
  feedingInfoEl.replaceChildren();
  if (!state.lastFeeding) {
    feedingInfoEl.append(el('p', null, 'Кормлений пока не отмечали'));
    return;
  }
  const fedAt = new Date(state.lastFeeding.fed_at);
  const time = el(
    'time',
    null,
    feedingDateFormatter.format(fedAt) + ', ' + feedingTimeFormatter.format(fedAt)
  );
  time.setAttribute('datetime', state.lastFeeding.fed_at);
  feedingInfoEl.append(el('p', 'feeding-name', state.lastFeeding.employee_name), time);
}

function renderState(state, conflict) {
  renderDate(state);
  renderSlots(state, conflict);
  renderFeeding(state);
}

function renderSlots(state, conflict) {
  closeOpenForm = null;
  slotsEl.replaceChildren();
  for (const slot of state.slots) {
    const message = conflict && conflict.slotTime === slot.slot_time ? conflict.message : '';
    slotsEl.append(createSlot(slot, message));
  }
}

function createSlot(slot, message) {
  const booked = slot.booked_by !== null;
  const time = slot.slot_time;
  const card = el('li', 'slot ' + (booked ? 'slot--booked' : 'slot--free'));

  const head = el('div', 'slot-head');
  head.append(el('span', 'slot-time', time));
  head.append(el('span', 'badge', booked ? 'Занят' : 'Свободен'));
  card.append(head);

  const alert = el('p', 'slot-alert', message);
  alert.id = 'slot-alert-' + time.replace(':', '');
  alert.setAttribute('role', 'alert');
  alert.hidden = message === '';

  if (booked) {
    card.append(el('p', 'slot-name', slot.booked_by), alert);
    return card;
  }

  const bookButton = el('button', 'button', 'Записаться');
  bookButton.type = 'button';
  bookButton.setAttribute('aria-label', 'Записаться на ' + time);
  bookButton.setAttribute('aria-expanded', 'false');
  card.append(bookButton);

  const form = el('form', 'book-form');
  form.hidden = true;
  const inputId = 'name-' + time.replace(':', '');
  const label = el('label', 'field-label', 'Ваше ФИО');
  label.htmlFor = inputId;
  const input = document.createElement('input');
  input.id = inputId;
  input.type = 'text';
  input.name = 'employeeName';
  input.placeholder = 'Например, Анна Тестова';
  input.maxLength = 120;
  input.autocomplete = 'name';
  const actions = el('div', 'form-actions');
  const submit = el('button', 'button', 'Подтвердить');
  submit.type = 'submit';
  const collapse = el('button', 'button button--ghost', 'Свернуть');
  collapse.type = 'button';
  actions.append(submit, collapse);
  form.append(label, input, actions);
  card.append(form, alert);

  function clearError() {
    alert.textContent = '';
    alert.hidden = true;
    input.removeAttribute('aria-invalid');
    input.removeAttribute('aria-describedby');
  }

  function showError(text) {
    alert.textContent = text;
    alert.hidden = false;
    input.setAttribute('aria-invalid', 'true');
    input.setAttribute('aria-describedby', alert.id);
  }

  function collapseForm() {
    form.hidden = true;
    bookButton.hidden = false;
    bookButton.setAttribute('aria-expanded', 'false');
    clearError();
  }

  bookButton.addEventListener('click', () => {
    if (closeOpenForm) closeOpenForm();
    closeOpenForm = collapseForm;
    form.hidden = false;
    bookButton.hidden = true;
    bookButton.setAttribute('aria-expanded', 'true');
    clearError();
    input.focus();
  });

  collapse.addEventListener('click', () => {
    collapseForm();
    closeOpenForm = null;
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    submit.disabled = true;
    clearError();
    try {
      const response = await fetch('/api/slots/book', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slotTime: time, employeeName: input.value }),
      });
      const payload = await response.json();
      if (response.status === 200) {
        renderState(payload);
        return;
      }
      if (response.status === 409) {
        renderState(payload.state, { slotTime: time, message: payload.error });
        return;
      }
      showError(payload.error);
    } catch {
      showError('Не удалось отправить запись. Попробуйте ещё раз.');
    } finally {
      submit.disabled = false;
    }
  });

  return card;
}

async function loadState() {
  try {
    const response = await fetch('/api/state');
    if (!response.ok) throw new Error('bad status');
    renderState(await response.json());
  } catch {
    statusEl.textContent = 'Не удалось загрузить слоты. Обновите страницу.';
    statusEl.hidden = false;
  }
}

function setFeedingError(message) {
  feedingAlertEl.textContent = message;
  feedingAlertEl.hidden = false;
  feedingInputEl.setAttribute('aria-invalid', 'true');
  feedingInputEl.setAttribute('aria-describedby', feedingAlertEl.id);
}

function clearFeedingError() {
  feedingAlertEl.textContent = '';
  feedingAlertEl.hidden = true;
  feedingInputEl.removeAttribute('aria-invalid');
  feedingInputEl.removeAttribute('aria-describedby');
}

feedingFormEl.addEventListener('submit', async (event) => {
  event.preventDefault();
  const submit = feedingFormEl.querySelector('button[type="submit"]');
  submit.disabled = true;
  clearFeedingError();
  try {
    const response = await fetch('/api/feedings', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ employeeName: feedingInputEl.value }),
    });
    const payload = await response.json();
    if (response.status === 201) {
      renderState(payload);
      feedingInputEl.value = '';
      return;
    }
    setFeedingError(payload.error);
  } catch {
    setFeedingError('Не удалось отметить кормление. Попробуйте ещё раз.');
  } finally {
    submit.disabled = false;
  }
});

loadState();
