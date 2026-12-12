const slotsEl = document.getElementById('slots');
const statusEl = document.getElementById('status');
const dateEl = document.getElementById('current-date');
const feedingInfoEl = document.getElementById('feeding-info');
const feedingFormEl = document.getElementById('feeding-form');
const feedingInputEl = document.getElementById('feeding-name');
const feedingAlertEl = document.getElementById('feeding-alert');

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

function renderState(state) {
  renderDate(state);
  renderSlots(state);
  renderFeeding(state);
}

function renderSlots(state, conflict) {
  slotsEl.replaceChildren();
  for (const slot of state.slots) {
    const message = conflict && conflict.slotTime === slot.slot_time ? conflict.message : '';
    slotsEl.append(createSlot(slot, message));
  }
}

function createSlot(slot, message) {
  const booked = slot.booked_by !== null;
  const card = el('li', 'slot ' + (booked ? 'slot--booked' : 'slot--free'));

  const head = el('div', 'slot-head');
  head.append(el('span', 'slot-time', slot.slot_time));
  head.append(el('span', 'badge', booked ? 'Занят' : 'Свободен'));
  card.append(head);

  const alert = el('p', 'slot-alert', message);
  alert.setAttribute('role', 'alert');
  alert.hidden = message === '';

  if (booked) {
    card.append(el('p', 'slot-name', slot.booked_by), alert);
    return card;
  }

  card.append(el('p', 'slot-hint', 'Слот свободен'));
  const bookButton = el('button', 'button', 'Записаться');
  bookButton.type = 'button';
  card.append(bookButton);

  const form = el('form', 'book-form');
  form.hidden = true;
  const inputId = 'name-' + slot.slot_time.replace(':', '');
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

  bookButton.addEventListener('click', () => {
    form.hidden = false;
    bookButton.hidden = true;
    alert.hidden = true;
    alert.textContent = '';
    input.focus();
  });

  collapse.addEventListener('click', () => {
    form.hidden = true;
    bookButton.hidden = false;
    alert.hidden = true;
    alert.textContent = '';
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    submit.disabled = true;
    try {
      const response = await fetch('/api/slots/book', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ slotTime: slot.slot_time, employeeName: input.value }),
      });
      const payload = await response.json();
      if (response.status === 200) {
        renderSlots(payload);
        return;
      }
      if (response.status === 409) {
        renderSlots(payload.state, { slotTime: slot.slot_time, message: payload.error });
        return;
      }
      alert.textContent = payload.error;
      alert.hidden = false;
    } catch {
      alert.textContent = 'Не удалось отправить запись. Попробуйте ещё раз.';
      alert.hidden = false;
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

feedingFormEl.addEventListener('submit', async (event) => {
  event.preventDefault();
  const submit = feedingFormEl.querySelector('button[type="submit"]');
  submit.disabled = true;
  feedingAlertEl.hidden = true;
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
    feedingAlertEl.textContent = payload.error;
    feedingAlertEl.hidden = false;
  } catch {
    feedingAlertEl.textContent = 'Не удалось отметить кормление. Попробуйте ещё раз.';
    feedingAlertEl.hidden = false;
  } finally {
    submit.disabled = false;
  }
});

loadState();
