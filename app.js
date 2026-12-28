import { openDB, getAll, getById, put, remove, update, readAllStores, replaceAllStores, setSetting, STORE_NAMES } from './db.js';
import {
  APP_VERSION, BACKUP_FORMAT_VERSION, uid, nowISO, todayISO, num, round, fmt, fmtDate, fmtDateTime,
  fmtDuration, escapeHTML, navyBodyFat, workoutVolume, countWorkoutSets, averageMoving, validateBackup,
  csvCell, toCSV, downloadBlob, lastCompletedExercise, clamp, isRepRangeAchieved
} from './utils.js';

const $ = (selector, root = document) => root.querySelector(selector);
const $$ = (selector, root = document) => [...root.querySelectorAll(selector)];
const app = $('#app');
const modal = $('#modal');
const toastRegion = $('#toast-region');

const state = {
  tab: 'train',
  plans: [], exercises: [], workouts: [], measurements: [], settings: {},
  selectedSessionId: null,
  routinePlanId: null,
  historyExerciseId: '',
  evolutionRange: 'all',
  measurementMetric: 'abdomen',
  navySex: 'male',
  activeWorkout: null,
  deferredInstall: null,
  waitingWorker: null
};

let timerInterval = null;
let lastTimerBeepAt = 0;
let workoutPersistQueue = Promise.resolve();

const MODALITY_LABELS = {
  traditional: 'Tradicional', emom: 'EMOM', amrap: 'AMRAP', isometric: 'Isométrico',
  timed: 'Por tiempo', cardio: 'Cardio'
};

function toast(message, type = 'success', timeout = 2600) {
  const node = document.createElement('div');
  node.className = `toast ${type}`;
  node.textContent = message;
  toastRegion.append(node);
  window.setTimeout(() => node.remove(), timeout);
}

function showModal(title, body, footer = '', className = '') {
  modal.className = `modal ${className}`.trim();
  modal.innerHTML = `
    <div class="modal-inner">
      <div class="modal-header"><h2>${escapeHTML(title)}</h2><button class="icon-action" type="button" data-action="close-modal" aria-label="Cerrar">✕</button></div>
      <div class="modal-body">${body}</div>
      ${footer ? `<div class="modal-footer">${footer}</div>` : ''}
    </div>`;
  if (!modal.open) modal.showModal();
}

function closeModal() {
  if (modal.open) modal.close();
  modal.innerHTML = '';
}

function confirmAction(message, yesText = 'Confirmar') {
  return new Promise(resolve => {
    showModal('Confirmar acción', `<p class="small muted">${escapeHTML(message)}</p>`,
      `<button class="button button-quiet" type="button" data-action="confirm-no">Cancelar</button><button class="button button-danger" type="button" data-action="confirm-yes">${escapeHTML(yesText)}</button>`);
    modal.dataset.confirmMode = 'true';
    const finish = (value) => {
      modal.removeEventListener('click', listener);
      modal.removeEventListener('cancel', cancelListener);
      closeModal();
      resolve(value);
    };
    const listener = (event) => {
      const action = event.target.closest('[data-action]')?.dataset.action;
      if (action === 'confirm-yes') finish(true);
      if (action === 'confirm-no' || action === 'close-modal') finish(false);
    };
    const cancelListener = () => finish(false);
    modal.addEventListener('click', listener);
    modal.addEventListener('cancel', cancelListener, { once: true });
  });
}

async function reloadData() {
  const [plans, exercises, workouts, measurements, settingsRows] = await Promise.all([
    getAll('plans'), getAll('exercises'), getAll('workouts'), getAll('measurements'), getAll('settings')
  ]);
  state.plans = plans;
  state.exercises = exercises;
  state.workouts = workouts;
  state.measurements = measurements;
  state.settings = Object.fromEntries(settingsRows.map(row => [row.key, row.value]));
  const active = workouts.filter(workout => workout.status === 'inProgress').sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt))[0] || null;
  state.activeWorkout = active;
  if (!state.plans.some(plan => plan.id === state.routinePlanId)) state.routinePlanId = null;
}

async function saveAndRefresh() {
  await reloadData();
  render();
}

function activePlan() {
  return state.plans.find(plan => plan.status === 'active') || null;
}

function planById(id) {
  return state.plans.find(plan => plan.id === id) || null;
}

function findConfig(planId, sessionId, configId) {
  const plan = planById(planId);
  const session = plan?.sessions?.find(item => item.id === sessionId);
  const config = session?.exercises?.find(item => item.id === configId);
  return { plan, session, config };
}

function getNextSession(plan) {
  const sessions = [...(plan?.sessions || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  if (!sessions.length) return null;
  const latest = state.workouts
    .filter(workout => workout.planId === plan.id && workout.status === 'completed')
    .sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt))[0];
  if (!latest) return sessions[0];
  const lastIndex = sessions.findIndex(session => session.id === latest.sessionId);
  return sessions[(lastIndex < 0 ? -1 : lastIndex) + 1] || sessions[0];
}

function setTab(tab) {
  state.tab = tab;
  state.routinePlanId = null;
  $$('.nav-item').forEach(button => {
    const selected = button.dataset.tab === tab;
    button.classList.toggle('active', selected);
    if (selected) button.setAttribute('aria-current', 'page');
    else button.removeAttribute('aria-current');
  });
  render();
  window.scrollTo({ top: 0, behavior: 'instant' });
}

function render() {
  if (state.tab === 'train') renderTrain();
  else if (state.tab === 'routines') renderRoutines();
  else renderEvolution();
  if (state.activeWorkout) startTimerTicker();
  else stopTimerTicker();
}

function renderTrain() {
  if (state.activeWorkout) {
    renderActiveWorkout();
    return;
  }
  const plan = activePlan();
  if (!plan) {
    app.innerHTML = `
      <div class="page-heading"><div><div class="eyebrow">SESIÓN DE HOY</div><h1>Entrenar</h1><p class="subtitle">Tu punto de partida, sin datos ficticios.</p></div></div>
      <div class="empty-state"><div class="empty-icon">＋</div><h3>Aún no tienes un plan activo</h3><p>Crea tu primer plan y añade las sesiones y ejercicios que quieras. Los planes se guardan aunque dejes de utilizarlos.</p><button class="button" data-action="create-plan">Crear mi primer plan</button></div>
      ${renderRecentWorkouts(3)}`;
    return;
  }
  const sessions = [...(plan.sessions || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  let proposed = getNextSession(plan);
  let selected = sessions.find(session => session.id === state.selectedSessionId) || proposed;
  if (selected && !sessions.some(session => session.id === state.selectedSessionId)) state.selectedSessionId = selected.id;
  if (!selected && sessions.length) selected = sessions[0];
  const completedCount = state.workouts.filter(workout => workout.planId === plan.id && workout.status === 'completed').length;
  const planDescription = plan.description ? `<p class="subtitle">${escapeHTML(plan.description)}</p>` : '';
  app.innerHTML = `
    <div class="page-heading"><div><div class="eyebrow">LISTO PARA ENTRENAR</div><h1>Entrenar</h1><p class="subtitle">Plan activo: <strong>${escapeHTML(plan.name)}</strong></p></div><span class="pill pill-green">ACTIVO</span></div>
    <div class="card card-accent stack">
      <div class="row row-between"><div><div class="eyebrow">TU PLAN</div><h2 style="margin-bottom:3px">${escapeHTML(plan.name)}</h2></div><span class="pill pill-blue">${sessions.length} sesiones</span></div>
      ${planDescription}
      <div class="grid-2"><div><div class="stat-value">${completedCount}</div><div class="stat-label">Entrenamientos completados</div></div><div><div class="stat-value">${sessions.length ? escapeHTML(proposed?.name || '—') : '—'}</div><div class="stat-label">Siguiente sesión propuesta</div></div></div>
    </div>
    <section class="section">
      <div class="section-heading"><h2>Elige sesión</h2><span class="section-note">Rotación automática</span></div>
      ${sessions.length ? `<div class="session-pick">${sessions.map(session => `<button class="session-chip ${selected?.id === session.id ? 'selected' : ''}" data-action="select-session" data-id="${session.id}">${escapeHTML(session.name)}</button>`).join('')}</div>` : `<div class="empty-state"><h3>Este plan todavía no tiene sesiones</h3><p>Añade sesiones desde la pestaña Rutinas.</p><button class="button button-secondary" data-action="go-routines">Gestionar plan</button></div>`}
    </section>
    ${selected ? `
      <section class="section card">
        <div class="row row-between"><div><div class="eyebrow">SESIÓN SELECCIONADA</div><h2 style="margin:0">${escapeHTML(selected.name)}</h2></div><span class="pill">${selected.exercises?.length || 0} ejercicios</span></div>
        <div class="stack top-space">${(selected.exercises || []).slice(0, 5).map((exercise, index) => `<div class="row"><span class="exercise-number">${index + 1}</span><div class="grow"><strong class="small">${escapeHTML(configExerciseName(exercise))}</strong><div class="tiny muted">${escapeHTML(MODALITY_LABELS[exercise.modality] || exercise.modality)} · ${configTargetSummary(exercise)}</div></div></div>`).join('') || `<p class="small muted">Añade ejercicios para completar esta sesión.</p>`}${(selected.exercises || []).length > 5 ? `<p class="tiny muted">Y ${(selected.exercises.length - 5)} ejercicios más…</p>` : ''}</div>
        <div class="divider"></div>
        <button class="button button-block" data-action="start-workout" data-session-id="${selected.id}" ${!(selected.exercises || []).length ? 'disabled' : ''}>INICIAR ENTRENAMIENTO <span aria-hidden="true">→</span></button>
      </section>` : ''}
    ${renderRecentWorkouts(3)}`;
}

function configExerciseName(config) {
  const catalog = state.exercises.find(exercise => exercise.id === config.exerciseId);
  return catalog?.name || config.snapshot?.name || 'Ejercicio eliminado';
}

function configTargetSummary(config) {
  if (config.modality === 'traditional' || config.modality === 'isometric') {
    const sets = config.sets || [];
    const target = config.modality === 'isometric'
      ? `${sets[0]?.targetSeconds || '—'} s`
      : config.repRange ? `${config.repRange.min}–${config.repRange.max} reps` : `${sets[0]?.reps || '—'} rep`;
    const rir = config.modality === 'traditional' && config.rirTarget !== undefined && config.rirTarget !== null && config.rirTarget !== '' ? ` · RIR ${config.rirTarget}` : '';
    return `${sets.length} series${sets.length ? ` · ${target}` : ''}${rir}`;
  }
  if (config.modality === 'emom') return `${fmtDuration(config.params?.durationSec || 0)} · cada ${config.params?.intervalSec || 1} min`;
  if (config.modality === 'amrap') return `${fmtDuration(config.params?.timeLimitSec || 0)} límite`;
  if (config.modality === 'timed') return 'Objetivo por tiempo';
  if (config.modality === 'cardio') return 'Tiempo / distancia';
  return '';
}

function renderRecentWorkouts(limit = 3) {
  const recent = [...state.workouts].filter(workout => workout.status !== 'inProgress').sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt)).slice(0, limit);
  if (!recent.length) return '';
  return `<section class="section"><div class="section-heading"><h2>Últimos entrenamientos</h2><button class="button button-quiet button-small" data-action="go-history">Ver historial</button></div><div class="card">${recent.map(workout => `<div class="history-row"><div class="history-row-main"><strong>${escapeHTML(workout.sessionName || 'Sesión')}</strong><span>${fmtDateTime(workout.startedAt)} · ${escapeHTML(workout.planName || 'Plan eliminado')}</span></div><div class="text-right"><strong class="small">${fmtDuration(workout.durationSec || 0)}</strong><span class="pill ${workout.status === 'completed' ? 'pill-green' : 'pill-orange'}">${workout.status === 'completed' ? 'Completo' : 'Parcial'}</span></div></div>`).join('')}</div></section>`;
}

function buildWorkoutExercise(config, workouts) {
  const previous = lastCompletedExercise(workouts, config.exerciseId);
  const configuredSets = (config.sets || []).map((set, index) => ({
    id: uid(), order: index,
    reps: set.reps ?? '', weight: set.weight ?? '',
    targetSeconds: set.targetSeconds ?? '', seconds: set.targetSeconds ?? '',
    done: false, note: ''
  }));
  const baseSets = structuredClone(configuredSets);
  const repRange = config.repRange ? structuredClone(config.repRange) : null;
  let progressionReady = false;
  if (previous?.exercise?.sets?.length) {
    const oldSets = previous.exercise.sets.filter(set => set.done);
    for (let index = 0; index < Math.min(baseSets.length, oldSets.length); index++) {
      const old = oldSets[index];
      if (old.reps !== undefined && old.reps !== null) baseSets[index].reps = old.reps;
      if (old.weight !== undefined && old.weight !== null) baseSets[index].weight = old.weight;
      if (old.seconds !== undefined && old.seconds !== null) baseSets[index].seconds = old.seconds;
    }
    const previousRange = previous.exercise.repRange;
    const previousRangeMatches = previousRange && repRange && Number(previousRange.min) === Number(repRange.min) && Number(previousRange.max) === Number(repRange.max);
    progressionReady = !!(previousRangeMatches && oldSets.length === configuredSets.length && isRepRangeAchieved(oldSets, repRange));
    if (progressionReady) baseSets.forEach(set => { set.reps = repRange.min; });
  }
  const previousParams = previous?.exercise?.result || previous?.exercise?.params || null;
  const params = structuredClone(config.params || {});
  if (previousParams) {
    for (const key of ['targetReps', 'weight', 'roundsDone', 'extraReps', 'actualSeconds', 'actualReps', 'actualDistanceKm', 'durationSec', 'distanceKm', 'speed', 'pace', 'resistance']) {
      if (previousParams[key] !== undefined && previousParams[key] !== null && previousParams[key] !== '') params[key] = previousParams[key];
    }
  }
  const catalogExercise = state.exercises.find(item => item.id === config.exerciseId);
  const previousDoneSets = previous?.exercise?.sets?.filter(set => set.done) || [];
  const previousSummary = previous ? (previous.exercise.modality === 'traditional'
    ? previousDoneSets.map(set => `${set.reps} × ${set.weight ?? 0} kg`).join(' · ')
    : previous.exercise.modality === 'isometric'
      ? previousDoneSets.map(set => `${set.seconds || set.targetSeconds} s · ${set.weight ?? 0} kg`).join(' · ')
      : Object.entries(previous.exercise.result || {}).filter(([key, value]) => key !== 'savedAt' && value !== '').slice(0, 4).map(([key, value]) => `${key}: ${value}`).join(' · ')) : '';
  const previousComments = previous?.exercise?.comment || '';
  const plannedSnapshot = structuredClone(config.snapshot || catalogExercise || { name: configExerciseName(config), modality: config.modality });
  const optionIds = [...new Set([config.exerciseId, ...(config.alternativeExerciseIds || [])])];
  const alternativeOptions = optionIds.map(id => {
    const item = state.exercises.find(exercise => exercise.id === id);
    return item && item.modality === config.modality ? { id: item.id, name: item.name, modality: item.modality } : null;
  }).filter(Boolean);
  return {
    id: uid(), configId: config.id, exerciseId: config.exerciseId,
    plannedExerciseId: config.exerciseId, plannedSnapshot,
    alternativeOptions, alternativeAttempts: [],
    snapshot: plannedSnapshot,
    modality: config.modality, restSec: config.restSec || 90, repRange, progressionReady,
    rirTarget: config.rirTarget ?? null,
    notes: config.notes || '', groupName: config.groupName || '', groupRounds: config.groupRounds || 1,
    groupRestSec: config.groupRestSec || 0,
    progressionInstruction: config.progressionInstruction || catalogExercise?.progressionInstruction || '',
    progressionIntent: config.progressionIntent || catalogExercise?.progressionIntent || '',
    previousInfo: previous ? { date: previous.workout.startedAt, planName: previous.workout.planName, sessionName: previous.workout.sessionName, summary: previousSummary, comments: previousComments } : null,
    sets: baseSets, templateSets: structuredClone(baseSets), params, templateParams: structuredClone(params),
    result: null, comment: '', started: false
  };
}

async function startWorkout(sessionId) {
  if (state.activeWorkout) { toast('Ya hay un entrenamiento en curso.', 'error'); return; }
  const plan = activePlan();
  const session = plan?.sessions?.find(item => item.id === sessionId);
  if (!plan || !session) { toast('No se encuentra la sesión seleccionada.', 'error'); return; }
  const workout = {
    id: uid(), planId: plan.id, planName: plan.name, sessionId: session.id, sessionName: session.name,
    startedAt: nowISO(), endedAt: null, durationSec: 0, status: 'inProgress', notes: '',
    planSnapshot: { id: plan.id, name: plan.name, description: plan.description || '' },
    sessionSnapshot: { id: session.id, name: session.name },
    exercises: (session.exercises || []).map(config => buildWorkoutExercise(config, state.workouts)),
    timer: null
  };
  await put('workouts', workout);
  state.selectedSessionId = sessionId;
  await reloadData();
  state.tab = 'train';
  $$('.nav-item').forEach(button => button.classList.toggle('active', button.dataset.tab === 'train'));
  render();
}

function renderActiveWorkout() {
  const workout = state.activeWorkout;
  if (!workout) return renderTrain();
  const elapsedSec = Math.max(0, Math.floor((Date.now() - new Date(workout.startedAt).getTime()) / 1000));
  const totalSets = workout.exercises.reduce((sum, exercise) => sum + (exercise.sets || []).length + (exercise.alternativeAttempts || []).reduce((part, attempt) => part + (attempt.sets || []).length, 0), 0);
  const doneSets = countWorkoutSets(workout);
  const completedExercises = workout.exercises.filter(exercise => exercise.modality === 'emom' || exercise.modality === 'amrap' || exercise.modality === 'timed' || exercise.modality === 'cardio' ? !!exercise.result : (exercise.sets || []).length > 0 && exercise.sets.every(set => set.done)).length;
  app.innerHTML = `
    <div class="page-heading"><div><div class="eyebrow">ENTRENAMIENTO EN CURSO</div><h1>${escapeHTML(workout.sessionName)}</h1><p class="subtitle">${escapeHTML(workout.planName)} · iniciado ${fmtDateTime(workout.startedAt)}</p></div><span class="pill pill-green">EN CURSO</span></div>
    <div class="grid-3" style="margin-bottom:13px">
      <div class="stat"><div class="stat-value" id="workout-elapsed">${fmtDuration(elapsedSec)}</div><div class="stat-label">Tiempo</div></div>
      <div class="stat"><div class="stat-value">${doneSets}/${totalSets}</div><div class="stat-label">Series realizadas</div></div>
      <div class="stat"><div class="stat-value">${completedExercises}/${workout.exercises.length}</div><div class="stat-label">Ejercicios listos</div></div>
    </div>
    ${workout.timer ? renderTimerPanel(workout.timer) : ''}
    ${workout.exercises.map((exercise, index) => renderWorkoutExercise(exercise, index)).join('')}
    <section class="section card">
      <div class="grid-2"><button class="button button-secondary" data-action="save-and-exit">Guardar y salir</button><button class="button" data-action="finish-workout">Finalizar sesión</button></div>
      <button class="button button-danger button-block top-space" data-action="discard-workout">Descartar entrenamiento</button>
      <p class="tiny muted">Los cambios se guardan automáticamente. Puedes guardar y salir para continuar después, o descartar la sesión para eliminarla por completo.</p>
    </section>`;
}

function renderWorkoutExercise(exercise, index) {
  const modality = exercise.modality;
  const traditional = modality === 'traditional' || modality === 'isometric';
  const title = exercise.snapshot?.name || 'Ejercicio';
  const repRange = modality === 'traditional' ? exercise.repRange : null;
  const rangeAchieved = !!(repRange && exercise.sets.length >= (exercise.templateSets || []).length && isRepRangeAchieved(exercise.sets, repRange));
  const targetText = modality === 'traditional' ? `${exercise.sets.length} series${repRange ? ` · ${repRange.min}–${repRange.max} reps` : ''} · descanso ${exercise.restSec}s` :
    modality === 'isometric' ? `${exercise.sets.length} series · objetivo ${exercise.sets[0]?.targetSeconds || '—'} s` :
    (MODALITY_LABELS[modality] || modality);
  const doubleProgressionNote = repRange ? (rangeAchieved
    ? `<div class="rep-range-guide achieved"><strong>¡Rango completado!</strong> Has llegado a ${repRange.max} repeticiones en todas las series. En la próxima sesión, aumenta la carga y vuelve a ${repRange.min} reps.</div>`
    : exercise.progressionReady
      ? `<div class="rep-range-guide ready"><strong>Hoy toca subir la carga.</strong> La última vez completaste el máximo en todas las series. Aumenta el peso y empieza de nuevo en ${repRange.min} reps.</div>`
      : `<div class="rep-range-guide"><strong>Doble progresión:</strong> mantén la carga e intenta avanzar de ${repRange.min} a ${repRange.max} reps. Cuando completes ${repRange.max} en todas las series, sube el peso en la próxima sesión y vuelve a ${repRange.min}.</div>`
  ) : '';
  const instruction = exercise.progressionInstruction ? `<div class="progression-note"><strong>Para hoy:</strong> ${escapeHTML(exercise.progressionInstruction)}</div>` : '';
  const rirBadge = modality === 'traditional' && exercise.rirTarget !== null && exercise.rirTarget !== undefined && exercise.rirTarget !== ''
    ? `<span class="pill pill-blue rir-target">RIR objetivo: ${escapeHTML(exercise.rirTarget)}</span>` : '';
  const group = exercise.groupName ? `<span class="pill pill-blue">${escapeHTML(exercise.groupName)} · ${exercise.groupRounds || 1} rondas${exercise.groupRestSec ? ` · ${exercise.groupRestSec}s entre rondas` : ''}</span>` : '';
  const isAlternative = exercise.exerciseId !== exercise.plannedExerciseId;
  const alternativeControl = (exercise.alternativeOptions || []).length > 1 ? `<div class="set-actions"><button class="button button-quiet button-small" type="button" data-action="change-workout-exercise" data-exercise-id="${exercise.id}">↔ Cambiar ejercicio</button>${isAlternative ? `<span class="pill pill-blue">Alternativa · previsto: ${escapeHTML(exercise.plannedSnapshot?.name || 'Ejercicio')}</span>` : ''}</div>` : '';
  const previousAttempts = (exercise.alternativeAttempts || []).map(attempt => {
    const done = (attempt.sets || []).filter(set => set.done);
    const summary = attempt.summary || (attempt.modality === 'traditional' ? done.map(set => `${set.reps} × ${set.weight ?? 0} kg`).join(' · ') : attempt.modality === 'isometric' ? done.map(set => `${set.seconds || set.targetSeconds} s`).join(' · ') : 'registro parcial');
    return `<div class="tiny muted top-space">Antes del cambio: ${escapeHTML(attempt.snapshot?.name || 'Ejercicio')} · ${escapeHTML(summary || 'sin series marcadas')}</div>`;
  }).join('');
  let content = '';
  if (traditional) {
    const loadLabel = 'kg';
    content = `
      <div class="set-header"><span>Serie</span><span>${modality === 'isometric' ? 'Segundos' : 'Reps'}</span><span>${loadLabel}</span><span>OK</span><span></span></div>
      <div class="set-list">${exercise.sets.map((set, setIndex) => `
        <div class="set-row ${set.done ? 'done' : ''}" data-set-row="${set.id}">
          <span class="set-index">${setIndex + 1}</span>
          <input class="input" type="number" min="0" step="1" inputmode="decimal" aria-label="${modality === 'isometric' ? 'Segundos' : 'Repeticiones'} serie ${setIndex + 1}" data-action="set-field" data-exercise-id="${exercise.id}" data-set-id="${set.id}" data-field="${modality === 'isometric' ? 'seconds' : 'reps'}" value="${escapeHTML(set[modality === 'isometric' ? 'seconds' : 'reps'] ?? '')}">
          <input class="input" type="number" min="0" step="0.5" inputmode="decimal" aria-label="Carga kg serie ${setIndex + 1}" data-action="set-field" data-exercise-id="${exercise.id}" data-set-id="${set.id}" data-field="weight" value="${escapeHTML(set.weight ?? '')}">
          <button class="set-check" type="button" data-action="toggle-set" data-exercise-id="${exercise.id}" data-set-id="${set.id}" aria-label="${set.done ? 'Desmarcar' : 'Marcar'} serie ${setIndex + 1}">${set.done ? '✓' : '✓'}</button>
          <button class="icon-action set-remove" type="button" data-action="remove-workout-set" data-exercise-id="${exercise.id}" data-set-id="${set.id}" aria-label="Eliminar serie ${setIndex + 1}">−</button>
        </div>`).join('')}</div>
      <div class="set-actions"><button class="button button-quiet button-small" data-action="add-workout-set" data-exercise-id="${exercise.id}">＋ Añadir serie</button>${modality === 'isometric' ? `<button class="button button-secondary button-small" data-action="start-hold-timer" data-exercise-id="${exercise.id}">▶ Iniciar isométrico</button>` : ''}<span class="tiny muted">Descanso: ${exercise.restSec}s</span></div>`;
  } else if (modality === 'emom') {
    content = renderSpecialFields(exercise, [
      ['targetReps', 'Reps objetivo', 'number', 'reps'], ['weight', 'Carga', 'number', 'kg'], ['roundsDone', 'Rondas completadas', 'number', '']
    ]) + `<div class="set-actions"><button class="button button-secondary button-small" data-action="start-protocol" data-exercise-id="${exercise.id}" data-timer-type="emom">▶ Iniciar EMOM ${fmtDuration(exercise.params.durationSec || 0)}</button><button class="button button-quiet button-small" data-action="save-special" data-exercise-id="${exercise.id}">Registrar resultado</button></div>`;
  } else if (modality === 'amrap') {
    content = renderSpecialFields(exercise, [
      ['roundsDone', 'Rondas completas', 'number', ''], ['extraReps', 'Reps adicionales', 'number', ''], ['weight', 'Carga', 'number', 'kg']
    ]) + `<div class="set-actions"><button class="button button-secondary button-small" data-action="start-protocol" data-exercise-id="${exercise.id}" data-timer-type="amrap">▶ Iniciar AMRAP ${fmtDuration(exercise.params.timeLimitSec || 0)}</button><button class="button button-quiet button-small" data-action="save-special" data-exercise-id="${exercise.id}">Registrar resultado</button></div>`;
  } else if (modality === 'timed') {
    content = renderSpecialFields(exercise, [
      ['actualSeconds', 'Tiempo empleado', 'number', 'seg'], ['actualReps', 'Repeticiones', 'number', ''], ['actualDistanceKm', 'Distancia', 'number', 'km']
    ]) + `<div class="set-actions">${exercise.params?.targetTimeSec ? `<button class="button button-secondary button-small" data-action="start-hold-timer" data-exercise-id="${exercise.id}" data-timer-type="timed">▶ Iniciar objetivo</button>` : ''}<button class="button button-quiet button-small" data-action="save-special" data-exercise-id="${exercise.id}">Registrar resultado</button></div>`;
  } else if (modality === 'cardio') {
    content = renderSpecialFields(exercise, [
      ['durationSec', 'Duración', 'number', 'seg'], ['distanceKm', 'Distancia', 'number', 'km'], ['speed', 'Velocidad', 'number', 'km/h'], ['pace', 'Ritmo', 'text', 'min/km'], ['resistance', 'Resistencia', 'number', '']
    ]) + `<div class="set-actions"><button class="button button-quiet button-small" data-action="save-special" data-exercise-id="${exercise.id}">Registrar resultado</button></div>`;
  }
  const completedBadge = (traditional && exercise.sets.length && exercise.sets.every(set => set.done)) || (!traditional && exercise.result) ? '<span class="pill pill-green">COMPLETADO</span>' : '';
  return `
    <section class="section card workout-exercise">
      <div class="workout-exercise-header">
        <span class="exercise-number">${index + 1}</span>
        <div class="exercise-title"><h3>${escapeHTML(title)}</h3><p>${escapeHTML(targetText)} ${group ? `· ${group}` : ''}</p>${rirBadge ? `<div class="top-space">${rirBadge}</div>` : ''}</div>
        <div class="exercise-tools">${completedBadge}<button class="icon-action" type="button" data-action="exercise-menu" data-exercise-id="${exercise.id}" aria-label="Opciones del ejercicio">···</button></div>
      </div>
      ${alternativeControl}
      ${previousAttempts}
      ${doubleProgressionNote}
      ${instruction}
      ${exercise.previousInfo ? `<div class="tiny muted top-space">Última vez (${fmtDate(exercise.previousInfo.date)}): ${escapeHTML(exercise.previousInfo.summary || 'Sesión registrada')} · ${escapeHTML(exercise.previousInfo.planName || '')}</div>${exercise.previousInfo.comments ? `<div class="progression-note top-space"><strong>Comentarios anteriores:</strong> ${escapeHTML(exercise.previousInfo.comments)}</div>` : ''}` : ''}
      ${exercise.notes ? `<p class="small muted top-space">${escapeHTML(exercise.notes)}</p>` : ''}
      ${content}
      <div class="section-note top-space">Próxima sesión</div>
      <div class="progression-buttons top-space">${['SUBIR', 'MANTENER', 'BAJAR'].map(intent => `<button type="button" class="${exercise.progressionIntent === intent ? 'selected' : ''}" data-action="progression" data-exercise-id="${exercise.id}" data-intent="${intent}">${intent}</button>`).join('')}</div>
      <div class="field top-space"><label>Comentario final del ejercicio</label><textarea class="textarea" rows="2" placeholder="Técnica, sensaciones, molestias…" data-action="exercise-comment" data-exercise-id="${exercise.id}">${escapeHTML(exercise.comment || '')}</textarea></div>
    </section>`;
}

function openWorkoutAlternatives(exerciseId) {
  const exercise = workoutExerciseById(exerciseId);
  if (!exercise) return;
  const choices = (exercise.alternativeOptions || []).filter(item => item.id !== exercise.exerciseId);
  if (!choices.length) { toast('Este ejercicio no tiene alternativas configuradas.', 'error'); return; }
  showModal('Cambiar ejercicio', `<p class="small muted">Elige qué ejercicio vas a realizar en lugar de <strong>${escapeHTML(exercise.snapshot?.name || 'el ejercicio actual')}</strong>. Se mantiene el número de series y el tipo de registro.</p><div class="stack top-space">${choices.map(item => `<button class="button button-secondary button-block" type="button" data-action="select-workout-alternative" data-exercise-id="${exercise.id}" data-alternative-id="${item.id}">${escapeHTML(item.name)}${item.id === exercise.plannedExerciseId ? ' · Ejercicio previsto' : ''}</button>`).join('')}</div>`, `<button class="button button-quiet" type="button" data-action="close-modal">Cancelar</button>`);
}

function hasWorkoutExerciseEntries(exercise) {
  const hasSetChanges = (exercise.sets || []).length !== (exercise.templateSets || []).length || (exercise.sets || []).some((set, index) => {
    const baseline = exercise.templateSets?.[index] || {};
    return set.done || ['reps', 'seconds', 'weight'].some(key => String(set[key] ?? '') !== String(baseline[key] ?? ''));
  });
  const hasParamChanges = Object.entries(exercise.params || {}).some(([key, value]) => String(value ?? '') !== String(exercise.templateParams?.[key] ?? ''));
  return hasSetChanges || hasParamChanges || !!exercise.result || !!exercise.timerCompleted || !!exercise.started || !!String(exercise.comment || '').trim();
}

function summarizeAttempt(exercise) {
  const entered = (exercise.sets || []).filter(set => set.done || ['reps', 'seconds', 'weight'].some(key => set[key] !== '' && set[key] !== null && set[key] !== undefined));
  const summary = exercise.modality === 'traditional' ? entered.map(set => `${set.reps || '—'} × ${set.weight ?? 0} kg${set.done ? ' ✓' : ''}`).join(' · ')
    : exercise.modality === 'isometric' ? entered.map(set => `${set.seconds || set.targetSeconds || '—'} s · ${set.weight ?? 0} kg${set.done ? ' ✓' : ''}`).join(' · ')
    : Object.entries(exercise.result || {}).filter(([key, value]) => key !== 'savedAt' && value !== '').slice(0, 5).map(([key, value]) => `${key}: ${value}`).join(' · ') || Object.entries(exercise.params || {}).filter(([key, value]) => value !== '' && value !== null && value !== undefined && String(value) !== String(exercise.templateParams?.[key] ?? '')).slice(0, 5).map(([key, value]) => `${key}: ${value}`).join(' · ');
  return {
    exerciseId: exercise.exerciseId, snapshot: structuredClone(exercise.snapshot || {}), modality: exercise.modality,
    sets: structuredClone(exercise.sets || []), params: structuredClone(exercise.params || {}), repRange: exercise.repRange ? structuredClone(exercise.repRange) : null,
    result: structuredClone(exercise.result || null), comment: exercise.comment || '', summary
  };
}

async function switchWorkoutExercise(exerciseId, alternativeId) {
  const exercise = workoutExerciseById(exerciseId);
  const target = state.exercises.find(item => item.id === alternativeId);
  if (!exercise || !target || target.modality !== exercise.modality) return;
  if (target.id === exercise.exerciseId) { closeModal(); return; }
  const hasEntries = hasWorkoutExerciseEntries(exercise);
  if (hasEntries) {
    const ok = await confirmAction(
      `Ya hay datos registrados en «${exercise.snapshot?.name || 'el ejercicio actual'}». Se conservarán como un tramo independiente del entrenamiento y podrás continuar con «${target.name}». ¿Cambiar?`,
      'Guardar y cambiar'
    );
    if (!ok) return;
  }
  const attempts = [...(exercise.alternativeAttempts || [])];
  if (hasEntries) attempts.push(summarizeAttempt(exercise));
  const config = {
    id: exercise.configId, exerciseId: target.id, snapshot: { id: target.id, name: target.name, modality: target.modality },
    modality: target.modality, sets: structuredClone(exercise.templateSets || exercise.sets || []),
    params: structuredClone(exercise.templateParams || exercise.params || {}), restSec: exercise.restSec,
    notes: exercise.notes, groupName: exercise.groupName, groupRounds: exercise.groupRounds,
    groupRestSec: exercise.groupRestSec, alternativeExerciseIds: (exercise.alternativeOptions || []).filter(item => item.id !== target.id).map(item => item.id),
    repRange: exercise.repRange ? structuredClone(exercise.repRange) : null
  };
  const replacement = buildWorkoutExercise(config, state.workouts);
  replacement.id = exercise.id;
  replacement.configId = exercise.configId;
  replacement.plannedExerciseId = exercise.plannedExerciseId || exercise.exerciseId;
  replacement.plannedSnapshot = structuredClone(exercise.plannedSnapshot || exercise.snapshot);
  replacement.alternativeOptions = structuredClone(exercise.alternativeOptions || []);
  replacement.alternativeAttempts = attempts;
  replacement.usedAlternative = replacement.exerciseId !== replacement.plannedExerciseId;
  if (state.activeWorkout.timer?.exerciseId === exercise.id) state.activeWorkout.timer = null;
  const index = state.activeWorkout.exercises.findIndex(item => item.id === exercise.id);
  state.activeWorkout.exercises[index] = replacement;
  closeModal();
  await persistActiveWorkout(true);
  toast(`Ejercicio cambiado a ${target.name}.`);
}

function renderSpecialFields(exercise, fields) {
  return `<div class="form-grid top-space">${fields.map(([key, label, type, unit]) => `
    <label class="field"><span>${label}${unit ? ` <span class="unit">${unit}</span>` : ''}</span>
      <input class="input" type="${type}" ${type === 'number' ? 'min="0" step="any" inputmode="decimal"' : ''} value="${escapeHTML(exercise.params?.[key] ?? '')}" data-action="special-field" data-exercise-id="${exercise.id}" data-field="${key}" placeholder="—">
    </label>`).join('')}</div>`;
}

function renderTimerPanel(timer) {
  let remaining = timer.paused ? timer.remainingSec : Math.max(0, Math.ceil((timer.endsAt - Date.now()) / 1000));
  const status = timer.finished ? 'FINALIZADO' : timer.paused ? 'PAUSADO' : 'EN MARCHA';
  const intervalInfo = timer.type === 'emom' ? `<div class="tiny muted">Ronda ${timer.currentRound || 1}/${timer.totalRounds || 1} · siguiente intervalo en ${Math.max(0, Math.ceil(((timer.nextIntervalAt || Date.now()) - Date.now()) / 1000))} s</div>` : '';
  return `<div class="timer-panel" id="timer-panel"><div class="row row-between"><div><div class="eyebrow">${timer.type === 'rest' ? 'DESCANSO' : `TEMPORIZADOR ${timer.type.toUpperCase()}`}</div><div class="timer-digits" id="timer-digits">${fmtDuration(remaining)}</div>${intervalInfo}</div><span class="pill ${remaining <= 5 && remaining > 0 ? 'pill-orange' : 'pill-blue'}">${status}</span></div><div class="timer-controls top-space"><button class="button button-secondary" data-action="timer-toggle" ${timer.finished ? 'disabled' : ''}>${timer.paused ? '▶ Continuar' : 'Ⅱ Pausar'}</button><button class="button button-quiet" data-action="timer-reset">↺ Reiniciar</button><button class="button button-quiet" data-action="timer-adjust">± Ajustar</button><button class="button button-quiet" data-action="timer-skip">Saltar</button></div></div>`;
}

function renderRoutines() {
  if (state.routinePlanId) {
    const plan = planById(state.routinePlanId);
    if (plan) { renderPlanDetail(plan); return; }
    state.routinePlanId = null;
  }
  if (state.showHistory) { renderHistory(); return; }
  const active = activePlan();
  const plans = [...state.plans].sort((a, b) => {
    const rank = { active: 0, saved: 1, archived: 2 };
    return (rank[a.status] ?? 3) - (rank[b.status] ?? 3) || new Date(b.updatedAt || b.createdAt) - new Date(a.updatedAt || a.createdAt);
  });
  app.innerHTML = `
    <div class="page-heading"><div><div class="eyebrow">CONFIGURACIÓN</div><h1>Rutinas</h1><p class="subtitle">Guarda distintos planes y cambia de uno a otro cuando lo necesites.</p></div><button class="button button-small" data-action="create-plan">＋ Nuevo plan</button></div>
    ${active ? `<div class="card card-accent row row-between"><div><div class="eyebrow">PLAN EN USO</div><strong>${escapeHTML(active.name)}</strong><div class="tiny muted">${active.sessions?.length || 0} sesiones</div></div><span class="pill pill-green">ACTIVO</span></div>` : ''}
    <section class="section"><div class="section-heading"><h2>Mis planes <span class="muted">(${plans.length})</span></h2><button class="button button-quiet button-small" data-action="show-history">Historial y estadísticas</button></div>
      ${plans.length ? `<div class="card">${plans.map(plan => `
        <div class="plan-row"><div class="plan-row-main"><div class="row row-wrap"><strong>${escapeHTML(plan.name)}</strong><span class="pill ${plan.status === 'active' ? 'pill-green' : plan.status === 'archived' ? 'pill-orange' : ''}">${plan.status === 'active' ? 'ACTIVO' : plan.status === 'archived' ? 'ARCHIVADO' : 'GUARDADO'}</span></div><span>${plan.sessions?.length || 0} sesiones · ${plan.description ? escapeHTML(plan.description) : 'Sin descripción'}</span></div><div class="row"><button class="icon-action" data-action="edit-plan" data-id="${plan.id}" title="Editar plan">✎</button><button class="icon-action" data-action="manage-plan" data-id="${plan.id}" title="Gestionar sesiones">→</button></div></div>`).join('')}</div>` : `<div class="empty-state"><div class="empty-icon">▤</div><h3>No hay planes guardados</h3><p>Crea un plan y organízalo en sesiones rotativas.</p><button class="button" data-action="create-plan">Crear plan</button></div>`}
    </section>
    ${renderRecentWorkouts(4)}`;
}

function renderPlanDetail(plan) {
  const sessions = [...(plan.sessions || [])].sort((a, b) => (a.order ?? 0) - (b.order ?? 0));
  app.innerHTML = `
    <div class="page-heading"><div><button class="button button-quiet button-small" data-action="back-plans">← Mis planes</button><div class="eyebrow top-space">GESTIÓN DEL PLAN</div><h1>${escapeHTML(plan.name)}</h1><p class="subtitle">${escapeHTML(plan.description || 'Sin descripción')}</p></div><button class="icon-action" data-action="edit-plan" data-id="${plan.id}" title="Editar plan">✎</button></div>
    <div class="card card-soft"><div class="row row-between"><div><div class="tiny muted">ESTADO</div><strong class="small">${plan.status === 'active' ? 'Plan activo' : plan.status === 'archived' ? 'Archivado' : 'Guardado'}</strong></div><div class="row row-wrap">${plan.status !== 'active' && plan.status !== 'archived' ? `<button class="button button-small" data-action="activate-plan" data-id="${plan.id}">Activar</button>` : ''}${plan.status === 'archived' ? `<button class="button button-small" data-action="unarchive-plan" data-id="${plan.id}">Recuperar</button>` : `<button class="button button-quiet button-small" data-action="archive-plan" data-id="${plan.id}">Archivar</button>`}</div></div><div class="row top-space"><button class="button button-quiet button-small" data-action="duplicate-plan" data-id="${plan.id}">Duplicar plan</button><button class="button button-danger button-small" data-action="delete-plan" data-id="${plan.id}">Eliminar</button></div></div>
    <section class="section"><div class="section-heading"><h2>Sesiones <span class="muted">(${sessions.length})</span></h2><button class="button button-small" data-action="create-session" data-plan-id="${plan.id}">＋ Sesión</button></div>
      ${sessions.length ? sessions.map((session, index) => `
        <div class="card">
          <div class="card-title-row"><div class="grow"><h3>${escapeHTML(session.name)}</h3><span class="tiny muted">${session.exercises?.length || 0} ejercicios</span></div><div class="row"><button class="icon-action" data-action="move-session" data-plan-id="${plan.id}" data-session-id="${session.id}" data-direction="-1" ${index === 0 ? 'disabled' : ''} title="Subir">↑</button><button class="icon-action" data-action="move-session" data-plan-id="${plan.id}" data-session-id="${session.id}" data-direction="1" ${index === sessions.length - 1 ? 'disabled' : ''} title="Bajar">↓</button><button class="icon-action" data-action="edit-session" data-plan-id="${plan.id}" data-session-id="${session.id}" title="Renombrar">✎</button></div></div>
          <div class="stack top-space">${(session.exercises || []).map((exercise, exerciseIndex) => `<div class="exercise-row"><div class="exercise-number">${exerciseIndex + 1}</div><div class="exercise-row-main"><strong>${escapeHTML(configExerciseName(exercise))}</strong><span>${escapeHTML(MODALITY_LABELS[exercise.modality] || exercise.modality)} · ${configTargetSummary(exercise)}${exercise.groupName ? ` · Grupo ${escapeHTML(exercise.groupName)}` : ''}${configAlternativeNames(exercise).length ? ` · Alternativas: ${escapeHTML(configAlternativeNames(exercise).join(', '))}` : ''}</span></div><div class="row"><button class="icon-action" data-action="edit-exercise" data-plan-id="${plan.id}" data-session-id="${session.id}" data-config-id="${exercise.id}" title="Editar">✎</button><button class="icon-action" data-action="move-exercise" data-plan-id="${plan.id}" data-session-id="${session.id}" data-config-id="${exercise.id}" data-direction="-1" title="Subir">↑</button><button class="icon-action" data-action="move-exercise" data-plan-id="${plan.id}" data-session-id="${session.id}" data-config-id="${exercise.id}" data-direction="1" title="Bajar">↓</button><button class="icon-action" data-action="remove-exercise" data-plan-id="${plan.id}" data-session-id="${session.id}" data-config-id="${exercise.id}" title="Eliminar">×</button></div></div>`).join('') || `<p class="small muted">Aún no hay ejercicios en esta sesión.</p>`}</div>
          <div class="row row-wrap top-space"><button class="button button-secondary button-small" data-action="add-exercise" data-plan-id="${plan.id}" data-session-id="${session.id}">＋ Añadir ejercicio</button><button class="button button-quiet button-small" data-action="duplicate-session" data-plan-id="${plan.id}" data-session-id="${session.id}">Duplicar sesión</button><button class="button button-quiet button-small" data-action="delete-session" data-plan-id="${plan.id}" data-session-id="${session.id}">Eliminar sesión</button></div>
        </div>`).join('') : `<div class="empty-state"><h3>Este plan aún no tiene sesiones</h3><p>Añade sesiones como Día A, Tren superior, Fuerza… Puedes crear tantas como necesites.</p><button class="button" data-action="create-session" data-plan-id="${plan.id}">Crear primera sesión</button></div>`}
    </section>`;
}

function renderHistory() {
  const workouts = [...state.workouts].filter(workout => workout.status !== 'inProgress').sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt));
  const options = [...state.exercises].sort((a, b) => a.name.localeCompare(b.name));
  const selectedExercise = options.find(exercise => exercise.id === state.historyExerciseId) || null;
  let series = [];
  if (selectedExercise) {
    for (const workout of workouts) {
      const segments = (workout.exercises || []).flatMap(item => [...(item.alternativeAttempts || []), item]).filter(item => item.exerciseId === selectedExercise.id);
      if (!segments.length) continue;
      if (segments.some(item => item.modality === 'traditional')) {
        const doneSets = segments.flatMap(item => item.modality === 'traditional' ? (item.sets || []).filter(set => set.done) : []);
        const bestWeight = doneSets.reduce((max, set) => Math.max(max, num(set.weight) || 0), 0);
        const totalVolume = doneSets.reduce((sum, set) => sum + (num(set.weight) || 0) * (num(set.reps) || 0), 0);
        series.push({ date: workout.startedAt, weight: bestWeight, volume: totalVolume, reps: doneSets.reduce((sum, set) => sum + (num(set.reps) || 0), 0) });
      }
    }
    series.reverse();
  }
  const completedWorkouts = workouts.filter(workout => workout.status === 'completed');
  const weekCount = completedWorkouts.filter(workout => new Date(workout.startedAt) >= new Date(Date.now() - 7 * 86400000)).length;
  const now = new Date();
  const monthCount = completedWorkouts.filter(workout => { const date = new Date(workout.startedAt); return date.getFullYear() === now.getFullYear() && date.getMonth() === now.getMonth(); }).length;
  const bestSessionVolume = completedWorkouts.reduce((best, workout) => Math.max(best, workoutVolume(workout)), 0);
  app.innerHTML = `
    <div class="page-heading"><div><button class="button button-quiet button-small" data-action="back-routines">← Rutinas</button><div class="eyebrow top-space">ANÁLISIS</div><h1>Historial</h1><p class="subtitle">Entrenamientos guardados y evolución del rendimiento.</p></div></div>
    <section class="section"><div class="grid-3"><div class="stat"><div class="stat-value">${weekCount}</div><div class="stat-label">Completados · últimos 7 días</div></div><div class="stat"><div class="stat-value">${monthCount}</div><div class="stat-label">Completados · este mes</div></div><div class="stat"><div class="stat-value">${fmt(bestSessionVolume, 0)}</div><div class="stat-label">Mayor volumen en una sesión (kg)</div></div></div></section>
    <section class="section card"><div class="section-heading"><h2>Ejercicio</h2></div><label class="field"><span class="field-label">Selecciona para ver la evolución</span><select class="select" id="history-exercise-select"><option value="">Seleccionar ejercicio…</option>${options.map(exercise => `<option value="${exercise.id}" ${exercise.id === state.historyExerciseId ? 'selected' : ''}>${escapeHTML(exercise.name)} · ${escapeHTML(MODALITY_LABELS[exercise.modality] || exercise.modality)}</option>`).join('')}</select></label>
      ${selectedExercise ? (series.length ? `<div class="section"><div class="grid-3"><div class="stat"><div class="stat-value">${fmt(Math.max(...series.map(item => item.weight)), 1)} kg</div><div class="stat-label">Carga máxima registrada</div></div><div class="stat"><div class="stat-value">${fmt(Math.max(...series.map(item => item.volume)), 0)}</div><div class="stat-label">Mayor volumen en sesión</div></div><div class="stat"><div class="stat-value">${series.length}</div><div class="stat-label">Sesiones con este ejercicio</div></div></div><div class="chart-wrap top-space"><canvas id="exercise-chart" aria-label="Evolución de carga máxima"></canvas></div><div class="chart-legend"><span><i class="legend-dot"></i>Carga máxima (kg)</span></div></div>` : `<p class="small muted top-space">No hay resultados tradicionales para este ejercicio todavía.</p>`) : `<p class="small muted top-space">Selecciona un ejercicio del catálogo para consultar su evolución entre planes.</p>`}
    </section>
    <section class="section"><div class="section-heading"><h2>Entrenamientos <span class="muted">(${workouts.length})</span></h2></div>
      ${workouts.length ? `<div class="card">${workouts.map(workout => `<div class="history-row"><div class="history-row-main"><strong>${escapeHTML(workout.sessionName || 'Sesión')}</strong><span>${fmtDateTime(workout.startedAt)} · ${escapeHTML(workout.planName || 'Plan')} · ${countWorkoutSets(workout)} series</span></div><div class="text-right"><strong class="small">${fmt(workoutVolume(workout), 0)} kg</strong><span class="pill ${workout.status === 'completed' ? 'pill-green' : 'pill-orange'}">${workout.status === 'completed' ? 'Completo' : 'Parcial'}</span><div class="row row-wrap top-space"><button class="button button-quiet button-small" data-action="workout-detail" data-id="${workout.id}">Ver</button><button class="button button-danger button-small" data-action="delete-workout" data-id="${workout.id}">Borrar</button></div></div></div>`).join('')}</div>` : `<div class="empty-state"><h3>Aún no hay entrenamientos</h3><p>Cuando registres una sesión, aparecerá aquí.</p></div>`}
    </section>`;
  if (selectedExercise && series.length) drawLineChart($('#exercise-chart'), [{ values: series.map(item => item.weight), color: '#2f8cff' }], series.map(item => fmtDate(item.date, { day: '2-digit', month: 'short' })));
}

function openPlanForm(planId = null) {
  const plan = planId ? planById(planId) : null;
  showModal(plan ? 'Editar plan' : 'Crear plan', `
    <form id="plan-form" data-form="plan">
      <input type="hidden" name="id" value="${plan?.id || ''}">
      <div class="stack"><label class="field"><span>Nombre del plan</span><input class="input" name="name" required maxlength="80" placeholder="Ej. Hipertrofia 3 días" value="${escapeHTML(plan?.name || '')}"></label><label class="field"><span>Descripción (opcional)</span><textarea class="textarea" name="description" maxlength="400" placeholder="Objetivo, periodo, observaciones…">${escapeHTML(plan?.description || '')}</textarea></label></div>
    </form>`, `<button class="button button-quiet" type="button" data-action="close-modal">Cancelar</button><button class="button" form="plan-form" type="submit">Guardar plan</button>`);
}

function openSessionForm(planId, sessionId = null) {
  const plan = planById(planId);
  const session = plan?.sessions?.find(item => item.id === sessionId);
  if (!plan) return;
  showModal(session ? 'Editar sesión' : 'Nueva sesión', `
    <form id="session-form" data-form="session"><input type="hidden" name="planId" value="${plan.id}"><input type="hidden" name="sessionId" value="${session?.id || ''}">
      <label class="field"><span>Nombre de la sesión</span><input class="input" name="name" required maxlength="80" placeholder="Ej. Día A · Tren superior" value="${escapeHTML(session?.name || '')}"></label>
    </form>`, `<button class="button button-quiet" type="button" data-action="close-modal">Cancelar</button><button class="button" type="submit" form="session-form">Guardar</button>`);
}

function setsEditorHTML(config, modality) {
  const defaultSets = modality === 'isometric' ? [{ targetSeconds: 30, weight: '' }, { targetSeconds: 30, weight: '' }, { targetSeconds: 30, weight: '' }] : [{ reps: 10, weight: '' }, { reps: 10, weight: '' }, { reps: 10, weight: '' }];
  const sets = config?.sets?.length ? config.sets : defaultSets;
  return `<div id="config-sets-editor" class="stack-tight">${sets.map((set, index) => setEditorRow(set, index, modality)).join('')}</div><button type="button" class="button button-quiet button-small top-space" data-action="config-add-set">＋ Añadir serie</button>`;
}

function setEditorRow(set, index, modality) {
  const firstLabel = modality === 'isometric' ? 'Tiempo (s)' : 'Reps';
  const firstField = modality === 'isometric' ? 'targetSeconds' : 'reps';
  return `<div class="grid-2 config-set-row" data-config-set="${index}"><label class="field config-reps-field"><span>${index + 1}. ${firstLabel}</span><input class="input" type="number" min="0" step="1" name="set_${index}_${firstField}" value="${escapeHTML(set[firstField] ?? '')}"></label><div class="row"><label class="field grow"><span>Carga (kg)</span><input class="input" type="number" min="0" step="0.5" name="set_${index}_weight" value="${escapeHTML(set.weight ?? '')}"></label><button class="icon-action" type="button" data-action="config-remove-set" data-index="${index}" title="Eliminar serie">−</button></div></div>`;
}

function renderAlternativePicker(config, modality, selectedExerciseId, preservedIds = []) {
  const selectedIds = new Set([...(config?.alternativeExerciseIds || []), ...preservedIds]);
  const candidates = state.exercises
    .filter(item => item.modality === modality && item.id !== selectedExerciseId)
    .sort((a, b) => a.name.localeCompare(b.name));
  const candidateList = candidates.length
    ? `<div class="alternative-picker">${candidates.map(item => `<label class="checkbox-line"><input type="checkbox" name="alternativeExerciseIds" value="${item.id}" ${selectedIds.has(item.id) ? 'checked' : ''}><span>${escapeHTML(item.name)}</span></label>`).join('')}</div>`
    : `<p class="tiny muted">Todavía no hay alternativas de esta modalidad en el catálogo.</p>`;
  return `<p class="field-hint">Selecciona los ejercicios a los que podrías cambiar si el material está ocupado. Solo aparecen ejercicios de la misma modalidad para mantener el mismo tipo de registro.</p>
    ${candidateList}
    <div class="alternative-add-row"><input class="input" id="alternative-new-name" type="text" maxlength="100" placeholder="Crear alternativa nueva…"><button class="button button-secondary button-small" type="button" data-action="create-alternative-catalog">Añadir</button></div>`;
}

function configAlternativeNames(config) {
  return (config?.alternativeExerciseIds || [])
    .map(id => state.exercises.find(item => item.id === id)?.name)
    .filter(Boolean);
}

async function addAlternativeToCatalog() {
  const form = $('#exercise-config-form');
  const input = $('#alternative-new-name', form);
  if (!form || !input) return;
  const name = input.value.trim();
  if (!name) { toast('Escribe el nombre de la alternativa.', 'error'); input.focus(); return; }
  const modality = $('#exercise-modality', form)?.value || 'traditional';
  const selectedExerciseId = $('#catalog-exercise-select', form)?.value || '';
  const existing = state.exercises.find(item => item.modality === modality && item.name.trim().toLocaleLowerCase() === name.toLocaleLowerCase());
  let catalogExercise = existing;
  if (!catalogExercise) {
    catalogExercise = { id: uid(), name, modality, createdAt: nowISO(), updatedAt: nowISO() };
    await put('exercises', catalogExercise);
    state.exercises.push(catalogExercise);
  }
  const picker = $('#alternative-exercises-picker', form);
  const checkedIds = picker ? $$('input[name="alternativeExerciseIds"]:checked', picker).map(item => item.value) : [];
  let storedIds = [];
  try { storedIds = JSON.parse(form.dataset.alternativeIds || '[]'); } catch { storedIds = []; }
  if (!Array.isArray(storedIds)) storedIds = [];
  const selectedIds = [...new Set([...storedIds, ...checkedIds, catalogExercise.id])];
  form.dataset.alternativeIds = JSON.stringify(selectedIds);
  if (picker) picker.innerHTML = renderAlternativePicker({ alternativeExerciseIds: selectedIds }, modality, selectedExerciseId);
  toast(existing ? 'Alternativa añadida a la selección.' : 'Ejercicio creado en el catálogo y seleccionado como alternativa.');
}

function openExerciseConfigForm(planId, sessionId, configId = null) {
  const { plan, session, config } = findConfig(planId, sessionId, configId);
  if (!plan || !session) return;
  const catalog = [...state.exercises].sort((a, b) => a.name.localeCompare(b.name));
  const modality = config?.modality || 'traditional';
  const selectedCatalog = config?.exerciseId || '';
  const catalogOptions = catalog.map(item => `<option value="${item.id}" ${item.id === selectedCatalog ? 'selected' : ''}>${escapeHTML(item.name)} · ${escapeHTML(MODALITY_LABELS[item.modality] || item.modality)}</option>`).join('');
  const body = `
    <form id="exercise-config-form" data-form="exercise-config" data-alternative-ids="${escapeHTML(JSON.stringify(config?.alternativeExerciseIds || []))}">
      <input type="hidden" name="planId" value="${planId}"><input type="hidden" name="sessionId" value="${sessionId}"><input type="hidden" name="configId" value="${config?.id || ''}">
      <div class="stack">
        <label class="field"><span>Ejercicio del catálogo</span><select class="select" name="exerciseId" id="catalog-exercise-select"><option value="">＋ Crear ejercicio nuevo…</option>${catalogOptions}</select><span class="field-hint">El catálogo permite reutilizar el mismo ejercicio en distintos planes y conservar su historial.</span></label>
        <label class="field" id="new-exercise-name-field"><span>Nombre / variante</span><input class="input" name="newExerciseName" maxlength="100" placeholder="Ej. Press banca con barra" value="${escapeHTML(config ? (state.exercises.find(item => item.id === config.exerciseId)?.name || config.snapshot?.name || '') : '')}"></label>
        <div class="form-grid"><label class="field"><span>Modalidad</span><select class="select" name="modality" id="exercise-modality"><option value="traditional" ${modality === 'traditional' ? 'selected' : ''}>Tradicional</option><option value="emom" ${modality === 'emom' ? 'selected' : ''}>EMOM</option><option value="amrap" ${modality === 'amrap' ? 'selected' : ''}>AMRAP</option><option value="isometric" ${modality === 'isometric' ? 'selected' : ''}>Isométrico</option><option value="timed" ${modality === 'timed' ? 'selected' : ''}>Por tiempo</option><option value="cardio" ${modality === 'cardio' ? 'selected' : ''}>Cardio</option></select></label><label class="field"><span>Descanso (segundos)</span><input class="input" type="number" min="0" max="3600" step="5" name="restSec" value="${config?.restSec ?? 90}"></label></div>
        <div id="traditional-fields" data-modality-fields="traditional" class="${['traditional','isometric'].includes(modality) ? '' : 'hidden'}"><div class="section-heading"><h3>Objetivos por serie</h3><span class="tiny muted">Reps / tiempo y kg</span></div>${setsEditorHTML(config, modality)}
          <div id="double-progression-config" class="rep-range-config ${modality === 'traditional' ? '' : 'hidden'}">
            <label class="checkbox-line"><input type="checkbox" id="double-progression-enabled" name="doubleProgressionEnabled" value="yes" ${config?.repRange ? 'checked' : ''}><span><strong>Usar doble progresión</strong> (rango de repeticiones)</span></label>
            <div id="double-progression-fields" class="${config?.repRange ? '' : 'hidden'} top-space">
              <div class="form-grid"><label class="field"><span>Desde (reps)</span><input class="input" type="number" min="1" max="99" step="1" name="repRangeMin" value="${config?.repRange?.min ?? 6}"></label><label class="field"><span>Hasta (reps)</span><input class="input" type="number" min="2" max="100" step="1" name="repRangeMax" value="${config?.repRange?.max ?? 10}"></label></div>
              <p class="rep-range-help">Mantén el mismo peso hasta completar el máximo en todas las series. En la siguiente sesión, aumenta la carga y vuelve al mínimo.</p>
            </div>
          </div>
        </div>
        <div id="rir-target-field" class="${modality === 'traditional' ? '' : 'hidden'}">
          <label class="field"><span>RIR objetivo (opcional)</span><select class="select" name="rirTarget" id="rir-target-select"><option value="">Sin especificar</option>${[0,1,2,3,4,5].map(value => `<option value="${value}" ${config?.rirTarget !== undefined && config?.rirTarget !== null && Number(config.rirTarget) === value ? 'selected' : ''}>${value}</option>`).join('')}</select><span class="field-hint">Repeticiones que te quedarían al terminar cada serie. 0 = ninguna repetición en reserva; 2 = podrías hacer unas 2 más.</span></label>
        </div>
        <div id="emom-fields" data-modality-fields="emom" class="stack ${modality === 'emom' ? '' : 'hidden'}"><div class="form-grid"><label class="field"><span>Duración (min)</span><input class="input" type="number" min="1" step="1" name="durationMin" value="${fmt((config?.params?.durationSec || 600) / 60, 0)}"></label><label class="field"><span>Intervalo (min)</span><input class="input" type="number" min="0.25" step="0.25" name="intervalMin" value="${config?.params?.intervalSec ? config.params.intervalSec / 60 : 1}"></label><label class="field"><span>Reps objetivo</span><input class="input" type="number" min="0" step="1" name="targetReps" value="${config?.params?.targetReps ?? ''}"></label><label class="field"><span>Carga (kg)</span><input class="input" type="number" min="0" step="0.5" name="emomWeight" value="${config?.params?.weight ?? ''}"></label></div></div>
        <div id="amrap-fields" data-modality-fields="amrap" class="stack ${modality === 'amrap' ? '' : 'hidden'}"><label class="field"><span>Tiempo límite (min)</span><input class="input" type="number" min="1" step="1" name="timeLimitMin" value="${fmt((config?.params?.timeLimitSec || 600) / 60, 0)}"></label><label class="field"><span>Ejercicios / repeticiones del bloque</span><textarea class="textarea" name="amrapStructure" placeholder="Ej. 10 sentadillas + 8 flexiones">${escapeHTML(config?.params?.structure || '')}</textarea></label><label class="field"><span>Carga opcional (kg)</span><input class="input" type="number" min="0" step="0.5" name="amrapWeight" value="${config?.params?.weight ?? ''}"></label></div>
        <div id="timed-fields" data-modality-fields="timed" class="stack ${modality === 'timed' ? '' : 'hidden'}"><label class="field"><span>Objetivo (texto)</span><input class="input" name="timedTarget" value="${escapeHTML(config?.params?.target || '')}" placeholder="Ej. Completar 2 km"></label><div class="form-grid"><label class="field"><span>Tiempo objetivo (seg)</span><input class="input" type="number" min="0" name="targetTimeSec" value="${config?.params?.targetTimeSec ?? ''}"></label><label class="field"><span>Distancia (km)</span><input class="input" type="number" min="0" step="0.01" name="targetDistanceKm" value="${config?.params?.targetDistanceKm ?? ''}"></label></div></div>
        <div id="cardio-fields" data-modality-fields="cardio" class="stack ${modality === 'cardio' ? '' : 'hidden'}"><div class="form-grid"><label class="field"><span>Tiempo objetivo (min)</span><input class="input" type="number" min="0" name="cardioDurationMin" value="${config?.params?.durationSec ? config.params.durationSec / 60 : ''}"></label><label class="field"><span>Distancia objetivo (km)</span><input class="input" type="number" min="0" step="0.01" name="cardioDistanceKm" value="${config?.params?.distanceKm ?? ''}"></label><label class="field"><span>Velocidad (km/h)</span><input class="input" type="number" min="0" step="0.1" name="cardioSpeed" value="${config?.params?.speed ?? ''}"></label><label class="field"><span>Resistencia</span><input class="input" type="number" min="0" step="1" name="cardioResistance" value="${config?.params?.resistance ?? ''}"></label></div></div>
        <div class="divider"></div>
        <div class="section-heading"><h3>Superseries / circuitos</h3><span class="tiny muted">Opcional</span></div>
        <div class="form-grid"><label class="field span-2"><span>Nombre del grupo</span><input class="input" name="groupName" value="${escapeHTML(config?.groupName || '')}" placeholder="Ej. Superserie A (vacío = sin grupo)"></label><label class="field"><span>Rondas</span><input class="input" type="number" min="1" max="30" name="groupRounds" value="${config?.groupRounds || 1}"></label><label class="field"><span>Descanso entre rondas (s)</span><input class="input" type="number" min="0" max="3600" name="groupRestSec" value="${config?.groupRestSec || 0}"></label></div>
        <label class="field"><span>Indicaciones / comentarios</span><textarea class="textarea" name="notes" placeholder="Técnica, rango de movimiento…">${escapeHTML(config?.notes || '')}</textarea></label>
        <div class="divider"></div>
        <div class="field"><strong>Alternativas (opcional)</strong><span class="field-hint">Ejercicios que podrás seleccionar durante el entrenamiento si el equipo está ocupado o no puedes hacer el ejercicio previsto.</span><div id="alternative-exercises-picker" class="top-space"></div></div>
      </div>
    </form>`;
  showModal(config ? 'Editar ejercicio' : 'Añadir ejercicio', body,
    `<button class="button button-quiet" type="button" data-action="close-modal">Cancelar</button><button class="button" type="submit" form="exercise-config-form">Guardar ejercicio</button>`);
  toggleExerciseModalFields();
}

function toggleExerciseModalFields() {
  const form = $('#exercise-config-form');
  if (!form) return;
  const modality = $('#exercise-modality', form)?.value || 'traditional';
  const isNew = !$('#catalog-exercise-select', form)?.value;
  $('#new-exercise-name-field', form)?.classList.toggle('hidden', !isNew);
  $$('[data-modality-fields]', form).forEach(node => node.classList.add('hidden'));
  const fieldKey = modality === 'isometric' ? 'traditional' : modality;
  $(`[data-modality-fields="${fieldKey}"]`, form)?.classList.remove('hidden');
  if (modality === 'isometric' || modality === 'traditional') {
    const editor = $('#config-sets-editor', form);
    if (editor) {
      const labels = $$('.config-set-row', editor);
      labels.forEach((row, index) => {
        const first = $('label span', row);
        if (first) first.textContent = `${index + 1}. ${modality === 'isometric' ? 'Tiempo (s)' : 'Reps'}`;
        const input = $('input', row);
        if (input) input.name = `set_${index}_${modality === 'isometric' ? 'targetSeconds' : 'reps'}`;
      });
    }
  }
  $('#rir-target-field', form)?.classList.toggle('hidden', modality !== 'traditional');
  const progressionConfig = $('#double-progression-config', form);
  const progressionEnabled = modality === 'traditional' && !!$('#double-progression-enabled', form)?.checked;
  progressionConfig?.classList.toggle('hidden', modality !== 'traditional');
  $('#double-progression-fields', form)?.classList.toggle('hidden', !progressionEnabled);
  form.classList.toggle('double-progression-on', progressionEnabled);
  const picker = $('#alternative-exercises-picker', form);
  if (picker) {
    const checkedIds = $$('input[name="alternativeExerciseIds"]:checked', picker).map(input => input.value);
    let storedIds = [];
    try { storedIds = JSON.parse(form.dataset.alternativeIds || '[]'); } catch { storedIds = []; }
    if (!Array.isArray(storedIds)) storedIds = [];
    const selectedIds = [...new Set([...storedIds, ...checkedIds])];
    form.dataset.alternativeIds = JSON.stringify(selectedIds);
    const selectedExerciseId = $('#catalog-exercise-select', form)?.value || '';
    picker.innerHTML = renderAlternativePicker({ alternativeExerciseIds: selectedIds }, modality, selectedExerciseId);
  }
}

function latestMeasurementValues() {
  const sorted = [...state.measurements].sort((a, b) => new Date(b.date || b.createdAt) - new Date(a.date || a.createdAt));
  const result = {};
  const keys = ['weight', 'height', 'abdomen', 'waist', 'neck', 'hip', 'chest', 'shoulders', 'armLeft', 'armRight', 'forearmLeft', 'forearmRight', 'thighLeft', 'thighRight', 'calfLeft', 'calfRight'];
  for (const key of keys) {
    const record = sorted.find(item => item[key] !== null && item[key] !== undefined && item[key] !== '');
    if (record) result[key] = record[key];
  }
  return result;
}

function renderEvolution() {
  const records = [...state.measurements].sort((a, b) => new Date(a.date || a.createdAt) - new Date(b.date || b.createdAt));
  const weights = records.filter(record => num(record.weight) !== null).map(record => ({ date: record.date, value: num(record.weight) }));
  const bodyFatRecords = records.filter(record => record.navy && num(record.navy.percent) !== null);
  const measureMetrics = [
    ['abdomen', 'Abdomen (ombligo)'], ['waist', 'Cintura'], ['neck', 'Cuello'], ['hip', 'Cadera'], ['chest', 'Pecho'],
    ['shoulders', 'Hombros'], ['armRight', 'Brazo derecho'], ['armLeft', 'Brazo izquierdo'], ['forearmRight', 'Antebrazo derecho'],
    ['forearmLeft', 'Antebrazo izquierdo'], ['thighRight', 'Muslo derecho'], ['thighLeft', 'Muslo izquierdo'],
    ['calfRight', 'Pantorrilla derecha'], ['calfLeft', 'Pantorrilla izquierda'], ['height', 'Altura']
  ];
  const selectedMetric = measureMetrics.find(([key]) => key === state.measurementMetric) || measureMetrics[0];
  const metricRecords = records.filter(record => num(record[selectedMetric[0]]) !== null);
  const latest = latestMeasurementValues();
  const latestWeight = weights.at(-1)?.value ?? null;
  const latestNavyRecord = bodyFatRecords.at(-1) || null;
  const latestBodyFat = latestNavyRecord?.navy?.percent ?? null;
  const bodyFatMass = latestNavyRecord?.navy?.fatMassKg ?? null;
  const leanMass = latestNavyRecord?.navy?.leanMassKg ?? null;
  const weightSeries = state.evolutionRange === '90' ? weights.filter(item => new Date(item.date) >= new Date(Date.now() - 90 * 86400000)) : weights;
  const moving = averageMoving(weightSeries);
  app.innerHTML = `
    <div class="page-heading"><div><div class="eyebrow">SEGUIMIENTO CORPORAL</div><h1>Evolución</h1><p class="subtitle">Peso, perímetros y estimación de composición corporal.</p></div></div>
    <section class="section">
      <div class="section-heading"><h2>Resumen actual</h2><span class="section-note">Último dato disponible</span></div>
      <div class="grid-3">
        <div class="stat"><div class="stat-value">${latestWeight === null ? '—' : `${fmt(latestWeight, 1)} kg`}</div><div class="stat-label">Peso corporal</div></div>
        <div class="stat"><div class="stat-value">${latestBodyFat === null ? '—' : `${fmt(latestBodyFat, 1)}%`}</div><div class="stat-label">Grasa estimada Navy</div></div>
        <div class="stat"><div class="stat-value">${latest.waist || latest.abdomen ? `${fmt(latest.waist || latest.abdomen, 1)} cm` : '—'}</div><div class="stat-label">Cintura / abdomen</div></div>
      </div>
      ${latestBodyFat !== null ? `<div class="card top-space"><div class="row row-between"><span class="small muted">Masa grasa estimada</span><strong>${fmt(bodyFatMass, 1)} kg</strong></div><div class="row row-between top-space"><span class="small muted">Masa libre de grasa estimada</span><strong>${fmt(leanMass, 1)} kg</strong></div><p class="tiny muted top-space">Estimación antropométrica, no medición directa. La masa libre de grasa no equivale a masa muscular.</p></div>` : ''}
    </section>
    <section class="section card">
      <div class="section-heading"><h2>Registro rápido de peso</h2><span class="pill pill-blue">RÁPIDO</span></div>
      <form id="weight-form" data-form="weight" class="form-grid"><label class="field"><span>Fecha</span><input class="input" type="date" name="date" value="${todayISO()}" required></label><label class="field"><span>Peso (kg)</span><input class="input" type="number" min="20" max="400" step="0.1" name="weight" value="" placeholder="93,4" required></label><div class="span-2"><button class="button button-block" type="submit">Guardar peso</button></div></form>
    </section>
    <section class="section card">
      <div class="section-heading"><h2>Historial de peso</h2><span class="section-note">${weights.length} registros</span></div>
      ${weights.length ? `<div class="segmented"><button data-action="weight-range" data-range="all" class="${state.evolutionRange === 'all' ? 'active' : ''}">Todo</button><button data-action="weight-range" data-range="90" class="${state.evolutionRange === '90' ? 'active' : ''}">90 días</button></div><div class="chart-wrap top-space"><canvas id="weight-chart" aria-label="Gráfico del peso corporal"></canvas></div><div class="chart-legend"><span><i class="legend-dot"></i>Peso</span><span><i class="legend-line"></i>Media móvil 7 días</span></div><div class="row row-between top-space"><span class="tiny muted">Último registro: ${fmtDate(weights.at(-1).date)}</span><strong class="small">${fmt(weights.at(-1).value, 1)} kg</strong></div>` : `<p class="small muted">Todavía no hay registros de peso.</p>`}
    </section>
    <section class="section card">
      <div class="section-heading"><h2>Medidas corporales</h2><span class="pill">OPCIONAL</span></div>
      <p class="small muted">Guarda todos los perímetros que quieras. Los lados derecho e izquierdo se almacenan por separado y ningún campo es obligatorio salvo la fecha.</p>
      <form id="measure-form" data-form="measure" class="stack">
        <label class="field"><span>Fecha de medición</span><input class="input" type="date" name="date" value="${todayISO()}" required></label>
        <div class="form-grid">
          ${measurementField('weight', 'Peso', 'kg', latest.weight)}${measurementField('height', 'Altura', 'cm', latest.height)}
          ${measurementField('abdomen', 'Abdomen (ombligo)', 'cm', latest.abdomen)}${measurementField('waist', 'Cintura (zona estrecha)', 'cm', latest.waist)}
          ${measurementField('neck', 'Cuello', 'cm', latest.neck)}${measurementField('hip', 'Cadera', 'cm', latest.hip)}
          ${measurementField('chest', 'Pecho', 'cm', latest.chest)}${measurementField('shoulders', 'Hombros', 'cm', latest.shoulders)}
          ${measurementField('armRight', 'Brazo derecho', 'cm', latest.armRight)}${measurementField('armLeft', 'Brazo izquierdo', 'cm', latest.armLeft)}
          ${measurementField('forearmRight', 'Antebrazo derecho', 'cm', latest.forearmRight)}${measurementField('forearmLeft', 'Antebrazo izquierdo', 'cm', latest.forearmLeft)}
          ${measurementField('thighRight', 'Muslo derecho', 'cm', latest.thighRight)}${measurementField('thighLeft', 'Muslo izquierdo', 'cm', latest.thighLeft)}
          ${measurementField('calfRight', 'Pantorrilla derecha', 'cm', latest.calfRight)}${measurementField('calfLeft', 'Pantorrilla izquierda', 'cm', latest.calfLeft)}
        </div>
        <button class="button button-block" type="submit">Guardar medidas</button>
      </form>
      ${records.length ? `<div class="divider"></div><div class="row row-between"><span class="small muted">Registros corporales</span><strong class="small">${records.length}</strong></div><div class="top-space">${records.slice(-5).reverse().map(record => `<div class="history-row"><div class="history-row-main"><strong>${fmtDate(record.date)}</strong><span>${record.weight ? `${fmt(record.weight, 1)} kg` : 'Sin peso'}${record.waist || record.abdomen ? ` · abdomen/cintura ${fmt(record.abdomen || record.waist, 1)} cm` : ''}</span></div><button class="button button-quiet button-small" data-action="measurement-detail" data-id="${record.id}">Ver</button></div>`).join('')}</div>` : ''}
    </section>
    <section class="section card">
      <div class="section-heading"><h2>Evolución de medidas</h2><span class="section-note">Historial por variable</span></div>
      <label class="field"><span class="field-label">Medida a representar</span><select class="select" id="measure-metric-select">${measureMetrics.map(([key, label]) => `<option value="${key}" ${key === selectedMetric[0] ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
      ${metricRecords.length ? `<div class="chart-wrap top-space"><canvas id="measure-chart" aria-label="Evolución de ${escapeHTML(selectedMetric[1])}"></canvas></div><div class="row row-between top-space"><span class="tiny muted">${metricRecords.length} registros · ${escapeHTML(selectedMetric[1])}</span><strong class="small">${fmt(metricRecords.at(-1)[selectedMetric[0]], 1)} cm</strong></div>` : `<p class="small muted top-space">Aún no hay registros para ${escapeHTML(selectedMetric[1].toLowerCase())}.</p>`}
    </section>
    <section class="section card">
      <div class="section-heading"><h2>Porcentaje de grasa · US Navy</h2><span class="pill pill-blue">ESTIMACIÓN</span></div>
      <p class="small muted">Se calcula con medidas en centímetros y conversiones internas a pulgadas. Utiliza el punto de medición indicado en cada campo.</p>
      <form id="navy-form" data-form="navy" class="stack">
        <label class="field"><span>Fecha de medición</span><input class="input" type="date" name="date" value="${todayISO()}" required></label>
        <label class="field"><span>Variante de fórmula</span><select class="select" name="sex" id="navy-sex"><option value="male" ${state.navySex === 'male' ? 'selected' : ''}>Masculina · altura, abdomen y cuello</option><option value="female" ${state.navySex === 'female' ? 'selected' : ''}>Femenina · altura, cintura, cadera y cuello</option></select></label>
        <div class="form-grid"><label class="field"><span>Altura (cm)</span><input class="input" type="number" min="100" max="250" step="0.1" name="heightCm" value="${latest.height ?? ''}" required></label><label class="field"><span id="navy-waist-label">${state.navySex === 'male' ? 'Abdomen (ombligo)' : 'Cintura' } (cm)</span><input class="input" type="number" min="30" max="200" step="0.1" name="waistCm" value="${state.navySex === 'male' ? (latest.abdomen ?? '') : (latest.waist ?? '')}" required></label><label class="field"><span>Cuello (cm)</span><input class="input" type="number" min="15" max="80" step="0.1" name="neckCm" value="${latest.neck ?? ''}" required></label><label class="field ${state.navySex === 'female' ? '' : 'hidden'}" id="navy-hip-field"><span>Cadera (cm)</span><input class="input" type="number" min="40" max="200" step="0.1" name="hipCm" value="${latest.hip ?? ''}" ${state.navySex === 'female' ? 'required' : ''}></label></div>
        <label class="field"><span>Peso actual (kg) para calcular masas</span><input class="input" type="number" min="20" max="400" step="0.1" name="weightKg" value="${latest.weight ?? ''}" placeholder="Opcional"></label>
        <button class="button button-block" type="submit">Calcular y guardar estimación</button>
      </form>
      ${bodyFatRecords.length ? `<div class="divider"></div><div class="section-heading"><h3>Evolución de grasa estimada</h3><span class="tiny muted">${bodyFatRecords.length} cálculos</span></div><div class="chart-wrap"><canvas id="navy-chart" aria-label="Evolución del porcentaje de grasa estimado"></canvas></div><div class="chart-legend"><span><i class="legend-dot"></i>Grasa corporal (%)</span></div>` : `<p class="tiny muted top-space">Los cálculos guardados aparecerán aquí.</p>`}
      <p class="tiny muted top-space">La fórmula US Navy ofrece una estimación antropométrica y puede desviarse de métodos de referencia. Repite las mediciones en condiciones similares para seguir tendencias, no valores absolutos.</p>
    </section>`;
  if (weights.length) drawLineChart($('#weight-chart'), [{ values: moving.map(item => item.value), color: '#2f8cff' }, { values: moving.map(item => item.average), color: '#2dcc83' }], moving.map(item => fmtDate(item.date, { day: '2-digit', month: 'short' })));
  if (metricRecords.length) drawLineChart($('#measure-chart'), [{ values: metricRecords.map(item => Number(item[selectedMetric[0]])), color: '#2f8cff' }], metricRecords.map(item => fmtDate(item.date, { day: '2-digit', month: 'short' })));
  if (bodyFatRecords.length) drawLineChart($('#navy-chart'), [{ values: bodyFatRecords.map(item => item.navy.percent), color: '#2f8cff' }], bodyFatRecords.map(item => fmtDate(item.date, { day: '2-digit', month: 'short' })));
}

function measurementField(name, label, unit, value) {
  const placeholder = value === null || value === undefined ? '—' : `Último: ${fmt(value, 1)}`;
  return `<label class="field"><span>${label} <span class="unit">${unit}</span></span><input class="input" type="number" min="0" step="0.1" name="${name}" value="" placeholder="${escapeHTML(placeholder)}"></label>`;
}

function drawLineChart(canvas, datasets, labels) {
  if (!canvas || !datasets?.length || !labels?.length) return;
  const rect = canvas.getBoundingClientRect();
  if (!rect.width || !rect.height) return;
  const ratio = Math.min(window.devicePixelRatio || 1, 2);
  canvas.width = Math.floor(rect.width * ratio);
  canvas.height = Math.floor(rect.height * ratio);
  const ctx = canvas.getContext('2d');
  ctx.scale(ratio, ratio);
  const width = rect.width, height = rect.height;
  const padding = { top: 14, right: 12, bottom: 25, left: 36 };
  const plotW = width - padding.left - padding.right;
  const plotH = height - padding.top - padding.bottom;
  const allValues = datasets.flatMap(dataset => dataset.values).filter(value => Number.isFinite(value));
  if (!allValues.length) return;
  let min = Math.min(...allValues), max = Math.max(...allValues);
  if (min === max) { min -= Math.max(1, min * .03); max += Math.max(1, max * .03); }
  const extra = (max - min) * .12; min -= extra; max += extra;
  ctx.font = '10px system-ui';
  ctx.strokeStyle = '#303a48'; ctx.lineWidth = 1;
  for (let i = 0; i <= 3; i++) {
    const y = padding.top + (plotH * i / 3);
    ctx.beginPath(); ctx.moveTo(padding.left, y); ctx.lineTo(width - padding.right, y); ctx.stroke();
    const val = max - ((max - min) * i / 3);
    ctx.fillStyle = '#9aa6b5'; ctx.textAlign = 'right'; ctx.fillText(fmt(val, 1), padding.left - 7, y + 3);
  }
  labels.forEach((label, index) => {
    const count = labels.length;
    if (count > 7 && index % Math.ceil(count / 5) !== 0 && index !== count - 1) return;
    const x = padding.left + (count === 1 ? plotW / 2 : plotW * index / (count - 1));
    ctx.fillStyle = '#778393'; ctx.textAlign = 'center'; ctx.fillText(label, x, height - 6);
  });
  datasets.forEach(dataset => {
    const points = dataset.values.map((value, index) => ({
      x: padding.left + (labels.length === 1 ? plotW / 2 : plotW * index / (labels.length - 1)),
      y: padding.top + plotH * (1 - (value - min) / (max - min)), value
    })).filter(point => Number.isFinite(point.value));
    if (!points.length) return;
    ctx.strokeStyle = dataset.color; ctx.fillStyle = dataset.color; ctx.lineWidth = 2.2;
    ctx.lineJoin = 'round'; ctx.lineCap = 'round'; ctx.beginPath();
    points.forEach((point, index) => index ? ctx.lineTo(point.x, point.y) : ctx.moveTo(point.x, point.y));
    ctx.stroke();
    points.forEach(point => { ctx.beginPath(); ctx.arc(point.x, point.y, 3.2, 0, Math.PI * 2); ctx.fill(); });
  });
}

async function activatePlan(planId) {
  const selected = planById(planId);
  if (!selected) return;
  for (const plan of state.plans) {
    if (plan.status === 'active') await put('plans', { ...plan, status: 'saved', updatedAt: nowISO() });
  }
  await put('plans', { ...selected, status: 'active', updatedAt: nowISO() });
  await reloadData();
  toast(`Plan «${selected.name}» activado.`);
  render();
}

async function duplicatePlan(planId) {
  const original = planById(planId);
  if (!original) return;
  const duplicate = {
    ...structuredClone(original), id: uid(), name: `${original.name} (copia)`, status: 'saved',
    createdAt: nowISO(), updatedAt: nowISO(),
    sessions: (original.sessions || []).map(session => ({
      ...session, id: uid(),
      exercises: (session.exercises || []).map(exercise => ({ ...exercise, id: uid(), sets: (exercise.sets || []).map(set => ({ ...set, id: uid() })) }))
    }))
  };
  await put('plans', duplicate);
  await reloadData();
  state.routinePlanId = duplicate.id;
  toast('Plan duplicado.');
  render();
}

async function archivePlan(planId, archived) {
  const plan = planById(planId);
  if (!plan) return;
  const status = archived ? 'archived' : (plan.status === 'active' ? 'active' : 'saved');
  if (archived && plan.status === 'active') {
    await put('plans', { ...plan, status: 'saved', updatedAt: nowISO() });
  }
  await put('plans', { ...plan, status: archived && plan.status !== 'active' ? status : (archived ? 'archived' : status), updatedAt: nowISO() });
  await reloadData();
  toast(archived ? 'Plan archivado.' : 'Plan recuperado.');
  render();
}

async function deletePlan(planId) {
  const plan = planById(planId);
  if (!plan) return;
  const ok = await confirmAction(`Se eliminará «${plan.name}» y su configuración. Los entrenamientos realizados y sus instantáneas históricas se conservarán.`, 'Eliminar plan');
  if (!ok) return;
  await remove('plans', planId);
  state.routinePlanId = null;
  await reloadData();
  toast('Plan eliminado. El historial se ha conservado.');
  render();
}

async function savePlanForm(form) {
  const data = new FormData(form);
  const id = data.get('id');
  const name = String(data.get('name') || '').trim();
  if (!name) throw new Error('El nombre del plan es obligatorio.');
  const existing = id ? planById(id) : null;
  const plan = {
    ...(existing || {}), id: existing?.id || uid(), name,
    description: String(data.get('description') || '').trim(),
    status: existing?.status || (activePlan() ? 'saved' : 'active'),
    sessions: existing?.sessions || [],
    createdAt: existing?.createdAt || nowISO(), updatedAt: nowISO()
  };
  await put('plans', plan);
  await reloadData();
  if (!existing) {
    state.routinePlanId = plan.id;
    state.tab = 'routines'; state.showHistory = false;
    $$('.nav-item').forEach(item => item.classList.toggle('active', item.dataset.tab === 'routines'));
  }
  closeModal();
  toast(existing ? 'Plan actualizado.' : 'Plan creado.');
  render();
}

async function saveSessionForm(form) {
  const data = new FormData(form);
  const plan = planById(String(data.get('planId')));
  if (!plan) throw new Error('No se encuentra el plan.');
  const sessionId = String(data.get('sessionId') || '');
  const name = String(data.get('name') || '').trim();
  if (!name) throw new Error('El nombre de la sesión es obligatorio.');
  const sessions = [...(plan.sessions || [])];
  const existingIndex = sessions.findIndex(item => item.id === sessionId);
  if (existingIndex >= 0) sessions[existingIndex] = { ...sessions[existingIndex], name };
  else sessions.push({ id: uid(), name, order: sessions.length, exercises: [] });
  await put('plans', { ...plan, sessions: sessions.map((item, index) => ({ ...item, order: index })), updatedAt: nowISO() });
  await reloadData(); closeModal(); toast(existingIndex >= 0 ? 'Sesión actualizada.' : 'Sesión creada.'); render();
}

async function moveItemInPlan(planId, sessionId, configId, direction) {
  const plan = planById(planId);
  if (!plan) return;
  const sessions = [...(plan.sessions || [])];
  if (!configId) {
    const index = sessions.findIndex(item => item.id === sessionId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= sessions.length) return;
    [sessions[index], sessions[target]] = [sessions[target], sessions[index]];
    sessions.forEach((session, order) => session.order = order);
  } else {
    const session = sessions.find(item => item.id === sessionId);
    if (!session) return;
    const exercises = [...(session.exercises || [])];
    const index = exercises.findIndex(item => item.id === configId);
    const target = index + direction;
    if (index < 0 || target < 0 || target >= exercises.length) return;
    [exercises[index], exercises[target]] = [exercises[target], exercises[index]];
    session.exercises = exercises;
  }
  await put('plans', { ...plan, sessions, updatedAt: nowISO() });
  await reloadData(); render();
}

async function deleteSession(planId, sessionId) {
  const plan = planById(planId);
  const session = plan?.sessions?.find(item => item.id === sessionId);
  if (!plan || !session) return;
  const ok = await confirmAction(`Se eliminará la sesión «${session.name}» del plan. Los entrenamientos ya realizados conservarán su copia histórica.`, 'Eliminar sesión');
  if (!ok) return;
  const sessions = plan.sessions.filter(item => item.id !== sessionId).map((item, index) => ({ ...item, order: index }));
  await put('plans', { ...plan, sessions, updatedAt: nowISO() });
  await reloadData(); toast('Sesión eliminada.'); render();
}

async function duplicateSession(planId, sessionId) {
  const plan = planById(planId);
  const original = plan?.sessions?.find(item => item.id === sessionId);
  if (!plan || !original) return;
  const duplicate = { ...structuredClone(original), id: uid(), name: `${original.name} (copia)`, order: plan.sessions.length,
    exercises: (original.exercises || []).map(exercise => ({ ...exercise, id: uid(), sets: (exercise.sets || []).map(set => ({ ...set, id: uid() })) })) };
  await put('plans', { ...plan, sessions: [...plan.sessions, duplicate], updatedAt: nowISO() });
  await reloadData(); toast('Sesión duplicada.'); render();
}

async function removeExerciseConfig(planId, sessionId, configId) {
  const plan = planById(planId);
  const session = plan?.sessions?.find(item => item.id === sessionId);
  const config = session?.exercises?.find(item => item.id === configId);
  if (!plan || !session || !config) return;
  const ok = await confirmAction(`Se quitará «${configExerciseName(config)}» de esta sesión. El catálogo y el historial no se borrarán.`, 'Quitar ejercicio');
  if (!ok) return;
  session.exercises = session.exercises.filter(item => item.id !== configId);
  await put('plans', { ...plan, updatedAt: nowISO() });
  await reloadData(); toast('Ejercicio retirado de la sesión.'); render();
}

function collectSetsFromForm(data, modality, repRangeMin = null) {
  const firstKey = modality === 'isometric' ? 'targetSeconds' : 'reps';
  const indexes = new Set();
  for (const key of data.keys()) {
    const match = key.match(/^set_(\d+)_(reps|targetSeconds|weight)$/);
    if (match) indexes.add(Number(match[1]));
  }
  return [...indexes].sort((a, b) => a - b).map(index => ({
    id: uid(), [firstKey]: modality === 'traditional' && repRangeMin !== null ? repRangeMin : (num(data.get(`set_${index}_${firstKey}`)) ?? ''),
    weight: num(data.get(`set_${index}_weight`)) ?? ''
  }));
}

async function saveExerciseConfigForm(form) {
  const data = new FormData(form);
  const { plan, session, config } = findConfig(String(data.get('planId')), String(data.get('sessionId')), String(data.get('configId') || '') || null);
  if (!plan || !session) throw new Error('No se encuentra la sesión.');
  const modality = String(data.get('modality'));
  const selectedExerciseId = String(data.get('exerciseId') || '');
  let catalogExercise;
  let isNewCatalogExercise = false;
  if (selectedExerciseId) {
    catalogExercise = state.exercises.find(item => item.id === selectedExerciseId);
    if (!catalogExercise) throw new Error('El ejercicio seleccionado ya no existe en el catálogo.');
    if (catalogExercise.modality !== modality) throw new Error('La modalidad del ejercicio seleccionado no coincide. Selecciona un ejercicio compatible o crea una variante nueva.');
  } else {
    const name = String(data.get('newExerciseName') || '').trim();
    if (!name) throw new Error('Indica el nombre del ejercicio nuevo.');
    catalogExercise = { id: uid(), name, modality, createdAt: nowISO(), updatedAt: nowISO() };
    isNewCatalogExercise = true;
  }
  const restSec = clamp(num(data.get('restSec')) ?? 90, 0, 3600);
  const rirTarget = modality === 'traditional' && data.get('rirTarget') !== '' ? num(data.get('rirTarget')) : null;
  if (rirTarget !== null && (!Number.isInteger(rirTarget) || rirTarget < 0 || rirTarget > 5)) {
    throw new Error('El RIR objetivo debe ser un número entero entre 0 y 5.');
  }
  let repRange = null;
  if (modality === 'traditional' && data.get('doubleProgressionEnabled') === 'yes') {
    const min = num(data.get('repRangeMin'));
    const max = num(data.get('repRangeMax'));
    if (!Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max > 100 || max <= min) {
      throw new Error('Indica un rango válido: el mínimo debe ser al menos 1 y el máximo debe ser mayor (hasta 100 reps).');
    }
    repRange = { min, max };
  }
  const sets = ['traditional', 'isometric'].includes(modality) ? collectSetsFromForm(data, modality, repRange?.min ?? null) : [];
  if (['traditional', 'isometric'].includes(modality) && !sets.length) throw new Error('Añade al menos una serie.');
  const params = {};
  if (modality === 'emom') {
    params.durationSec = Math.max(60, (num(data.get('durationMin')) || 10) * 60);
    params.intervalSec = Math.max(15, (num(data.get('intervalMin')) || 1) * 60);
    if (params.durationSec < params.intervalSec) throw new Error('La duración EMOM debe ser igual o mayor que el intervalo.');
    params.targetReps = num(data.get('targetReps')) ?? '';
    params.weight = num(data.get('emomWeight')) ?? '';
  } else if (modality === 'amrap') {
    params.timeLimitSec = Math.max(60, (num(data.get('timeLimitMin')) || 10) * 60);
    params.structure = String(data.get('amrapStructure') || '').trim();
    params.weight = num(data.get('amrapWeight')) ?? '';
  } else if (modality === 'timed') {
    params.target = String(data.get('timedTarget') || '').trim();
    params.targetTimeSec = num(data.get('targetTimeSec')) ?? '';
    params.targetDistanceKm = num(data.get('targetDistanceKm')) ?? '';
  } else if (modality === 'cardio') {
    params.durationSec = num(data.get('cardioDurationMin')) !== null ? num(data.get('cardioDurationMin')) * 60 : '';
    params.distanceKm = num(data.get('cardioDistanceKm')) ?? '';
    params.speed = num(data.get('cardioSpeed')) ?? '';
    params.resistance = num(data.get('cardioResistance')) ?? '';
  }
  const nextConfig = {
    ...(config || {}), id: config?.id || uid(), exerciseId: catalogExercise.id,
    snapshot: { id: catalogExercise.id, name: catalogExercise.name, modality }, modality,
    restSec, sets, params, repRange, rirTarget,
    groupName: String(data.get('groupName') || '').trim(),
    groupRounds: clamp(num(data.get('groupRounds')) || 1, 1, 30),
    groupRestSec: clamp(num(data.get('groupRestSec')) || 0, 0, 3600),
    notes: String(data.get('notes') || '').trim(),
    alternativeExerciseIds: [...new Set(data.getAll('alternativeExerciseIds').map(String))]
      .filter(id => id !== catalogExercise.id && state.exercises.some(item => item.id === id && item.modality === modality)),
    progressionInstruction: config?.progressionInstruction || ''
  };
  const exercises = [...(session.exercises || [])];
  const index = exercises.findIndex(item => item.id === nextConfig.id);
  if (index >= 0) exercises[index] = nextConfig; else exercises.push(nextConfig);
  session.exercises = exercises;
  if (isNewCatalogExercise) {
    await put('exercises', catalogExercise);
    state.exercises.push(catalogExercise);
  }
  await put('plans', { ...plan, updatedAt: nowISO() });
  await reloadData(); closeModal(); toast(config ? 'Ejercicio actualizado.' : 'Ejercicio añadido.'); render();
}

function addConfigSet() {
  const form = $('#exercise-config-form');
  const editor = $('#config-sets-editor', form);
  if (!editor) return;
  const modality = $('#exercise-modality', form).value;
  const index = $$('.config-set-row', editor).length;
  const rangeMin = num($('#repRangeMin', form)?.value);
  const defaultReps = $('#double-progression-enabled', form)?.checked && rangeMin ? rangeMin : 10;
  editor.insertAdjacentHTML('beforeend', setEditorRow(modality === 'isometric' ? { targetSeconds: 30, weight: '' } : { reps: defaultReps, weight: '' }, index, modality));
}

function removeConfigSet(index) {
  const editor = $('#config-sets-editor');
  if (!editor) return;
  const row = $(`.config-set-row[data-config-set="${index}"]`, editor);
  row?.remove();
  $$('.config-set-row', editor).forEach((item, newIndex) => {
    item.dataset.configSet = newIndex;
    const label = $('label span', item);
    if (label) label.textContent = `${newIndex + 1}. ${$('#exercise-modality').value === 'isometric' ? 'Tiempo (s)' : 'Reps'}`;
    $$('input', item).forEach(input => {
      const suffix = input.name.split('_').at(-1);
      input.name = `set_${newIndex}_${suffix}`;
    });
    const removeButton = $('button[data-action="config-remove-set"]', item);
    if (removeButton) removeButton.dataset.index = newIndex;
  });
}

async function persistActiveWorkout(renderAfter = false) {
  const workout = state.activeWorkout;
  if (!workout) return;
  workout.updatedAt = nowISO();
  const save = workoutPersistQueue.catch(() => {}).then(() => put('workouts', workout));
  workoutPersistQueue = save;
  await save;
  const index = state.workouts.findIndex(item => item.id === workout.id);
  if (index >= 0) state.workouts[index] = workout;
  else state.workouts.push(workout);
  if (renderAfter && state.activeWorkout?.id === workout.id) renderActiveWorkout();
}

function workoutExerciseById(id) {
  return state.activeWorkout?.exercises?.find(exercise => exercise.id === id) || null;
}

function hasWorkAfter(exerciseIndex, setIndex) {
  const workout = state.activeWorkout;
  for (let e = exerciseIndex; e < workout.exercises.length; e++) {
    const exercise = workout.exercises[e];
    const start = e === exerciseIndex ? setIndex + 1 : 0;
    if (['traditional', 'isometric'].includes(exercise.modality)) {
      if ((exercise.sets || []).slice(start).some(set => !set.done)) return true;
    } else if (!exercise.result) return true;
  }
  return false;
}

async function toggleWorkoutSet(exerciseId, setId) {
  const workout = state.activeWorkout;
  const exerciseIndex = workout?.exercises.findIndex(item => item.id === exerciseId) ?? -1;
  const exercise = workout?.exercises[exerciseIndex];
  const set = exercise?.sets?.find(item => item.id === setId);
  if (!exercise || !set) return;
  if (!set.done) {
    const requiredField = exercise.modality === 'isometric' ? 'seconds' : 'reps';
    if (num(set[requiredField]) === null) {
      toast(exercise.modality === 'isometric' ? 'Introduce el tiempo realizado antes de marcar la serie.' : 'Introduce las repeticiones antes de marcar la serie.', 'error');
      return;
    }
    set.done = true;
    set.doneAt = nowISO();
    if (exercise.restSec > 0 && hasWorkAfter(exerciseIndex, exercise.sets.findIndex(item => item.id === setId))) {
      workout.timer = { type: 'rest', exerciseId, durationSec: exercise.restSec, remainingSec: exercise.restSec, endsAt: Date.now() + exercise.restSec * 1000, paused: false, finished: false };
    }
  } else {
    set.done = false;
    delete set.doneAt;
    if (workout.timer?.type === 'rest') workout.timer = null;
  }
  await persistActiveWorkout(true);
  if (set.done && workout.timer?.type === 'rest') startTimerTicker();
}

async function updateWorkoutSetField(exerciseId, setId, field, value) {
  const exercise = workoutExerciseById(exerciseId);
  const set = exercise?.sets?.find(item => item.id === setId);
  if (!set) return;
  set[field] = field === 'note' ? value : (value === '' ? '' : (num(value) ?? value));
  await persistActiveWorkout(false);
  const row = $(`[data-set-row="${setId}"]`);
  if (row) row.classList.toggle('done', !!set.done);
}

async function updateSpecialField(exerciseId, field, value) {
  const exercise = workoutExerciseById(exerciseId);
  if (!exercise) return;
  exercise.params ||= {};
  exercise.params[field] = value === '' ? '' : (num(value) ?? value);
  await persistActiveWorkout(false);
}

async function updateExerciseComment(exerciseId, value) {
  const exercise = workoutExerciseById(exerciseId);
  if (!exercise) return;
  exercise.comment = value;
  await persistActiveWorkout(false);
}

async function addWorkoutSet(exerciseId) {
  const exercise = workoutExerciseById(exerciseId);
  if (!exercise || !['traditional', 'isometric'].includes(exercise.modality)) return;
  const previous = exercise.sets.at(-1) || {};
  exercise.sets.push({ id: uid(), order: exercise.sets.length, reps: previous.reps ?? '', weight: previous.weight ?? '',
    seconds: previous.seconds ?? previous.targetSeconds ?? '', targetSeconds: previous.targetSeconds ?? '', done: false });
  await persistActiveWorkout(true);
}

async function removeWorkoutSet(exerciseId, setId) {
  const exercise = workoutExerciseById(exerciseId);
  if (!exercise) return;
  if (exercise.sets.length <= 1) { toast('Un ejercicio debe conservar al menos una serie.', 'error'); return; }
  const set = exercise.sets.find(item => item.id === setId);
  if (set?.done) {
    const ok = await confirmAction('Esta serie ya está registrada. ¿Quieres eliminarla del entrenamiento actual?', 'Eliminar serie');
    if (!ok) return;
  }
  exercise.sets = exercise.sets.filter(item => item.id !== setId);
  exercise.sets.forEach((item, index) => item.order = index);
  await persistActiveWorkout(true);
}

async function saveSpecialExercise(exerciseId) {
  const exercise = workoutExerciseById(exerciseId);
  if (!exercise) return;
  const values = { ...(exercise.params || {}) };
  const relevant = exercise.modality === 'emom' ? ['targetReps', 'weight', 'roundsDone'] :
    exercise.modality === 'amrap' ? ['roundsDone', 'extraReps', 'weight'] :
    exercise.modality === 'timed' ? ['actualSeconds', 'actualReps', 'actualDistanceKm'] :
    ['durationSec', 'distanceKm', 'speed', 'pace', 'resistance'];
  for (const key of relevant) {
    const input = $(`[data-action="special-field"][data-exercise-id="${exerciseId}"][data-field="${key}"]`);
    if (input) values[key] = input.value === '' ? '' : (num(input.value) ?? input.value);
  }
  if (exercise.modality === 'cardio' && !values.durationSec && !values.distanceKm) {
    toast('Registra al menos duración o distancia.', 'error'); return;
  }
  if (exercise.modality === 'timed' && !values.actualSeconds && !values.actualReps && !values.actualDistanceKm) {
    toast('Registra al menos tiempo, repeticiones o distancia.', 'error'); return;
  }
  if (exercise.modality === 'emom' && !values.roundsDone) {
    toast('Indica las rondas completadas.', 'error'); return;
  }
  if (exercise.modality === 'amrap' && !values.roundsDone && !values.extraReps) {
    toast('Indica las rondas o repeticiones completadas.', 'error'); return;
  }
  exercise.result = { ...values, savedAt: nowISO(), timerCompleted: !!exercise.timerCompleted };
  exercise.started = true;
  await persistActiveWorkout(true);
  toast('Resultado registrado.');
}

async function startProtocolTimer(exerciseId, type) {
  const exercise = workoutExerciseById(exerciseId);
  if (!exercise) return;
  const durationSec = type === 'emom' ? exercise.params.durationSec : exercise.params.timeLimitSec;
  if (!durationSec || durationSec < 1) { toast('Configura primero la duración del temporizador.', 'error'); return; }
  const now = Date.now();
  state.activeWorkout.timer = { type, exerciseId, durationSec, remainingSec: durationSec, endsAt: now + durationSec * 1000, startedAt: now, paused: false, finished: false,
    ...(type === 'emom' ? { intervalSec: exercise.params.intervalSec || 60, totalRounds: Math.ceil(durationSec / (exercise.params.intervalSec || 60)), currentRound: 1, nextIntervalAt: now + (exercise.params.intervalSec || 60) * 1000 } : {}) };
  exercise.timerCompleted = false;
  await persistActiveWorkout(true);
  startTimerTicker();
}

async function startHoldTimer(exerciseId, type = 'isometric') {
  const exercise = workoutExerciseById(exerciseId);
  if (!exercise) return;
  let durationSec = 0;
  if (type === 'isometric') {
    const nextSet = (exercise.sets || []).find(set => !set.done);
    durationSec = num(nextSet?.targetSeconds || nextSet?.seconds) || 30;
  } else durationSec = num(exercise.params?.targetTimeSec) || 0;
  if (!durationSec) { toast('Configura primero el tiempo objetivo.', 'error'); return; }
  const now = Date.now();
  state.activeWorkout.timer = { type, exerciseId, durationSec, remainingSec: durationSec, endsAt: now + durationSec * 1000, startedAt: now, paused: false, finished: false };
  await persistActiveWorkout(true);
  startTimerTicker();
}

async function timerToggle() {
  const timer = state.activeWorkout?.timer;
  if (!timer || timer.finished) return;
  if (timer.paused) {
    const now = Date.now();
    const pausedFor = timer.pausedAt ? Math.max(0, now - timer.pausedAt) : 0;
    if (timer.startedAt) timer.startedAt += pausedFor;
    if (timer.nextIntervalAt) timer.nextIntervalAt += pausedFor;
    timer.endsAt = now + Math.max(0, timer.remainingSec || 0) * 1000;
    timer.paused = false;
    timer.pausedAt = null;
  } else {
    const now = Date.now();
    timer.remainingSec = Math.max(0, Math.ceil((timer.endsAt - now) / 1000));
    timer.paused = true;
    timer.pausedAt = now;
  }
  await persistActiveWorkout(true);
  startTimerTicker();
}

async function timerReset() {
  const timer = state.activeWorkout?.timer;
  if (!timer) return;
  const now = Date.now();
  timer.remainingSec = timer.durationSec;
  timer.endsAt = now + timer.durationSec * 1000;
  timer.startedAt = now;
  if (timer.type === 'emom') {
    timer.currentRound = 1;
    timer.totalRounds = Math.ceil(timer.durationSec / timer.intervalSec);
    timer.nextIntervalAt = now + timer.intervalSec * 1000;
  }
  timer.paused = false; timer.pausedAt = null; timer.finished = false;
  await persistActiveWorkout(true); startTimerTicker();
}

async function timerAdjust() {
  const timer = state.activeWorkout?.timer;
  if (!timer) return;
  const current = timer.paused ? timer.remainingSec : Math.max(0, Math.ceil((timer.endsAt - Date.now()) / 1000));
  const response = window.prompt('Nueva duración en segundos:', String(current));
  if (response === null) return;
  const duration = num(response);
  if (duration === null || duration < 0 || duration > 86400) { toast('Introduce un tiempo válido entre 0 y 24 horas.', 'error'); return; }
  timer.durationSec = duration;
  timer.remainingSec = duration;
  const now = Date.now();
  timer.paused = false; timer.pausedAt = null; timer.finished = false;
  timer.startedAt = now;
  timer.endsAt = now + duration * 1000;
  if (timer.type === 'emom') {
    timer.currentRound = 1;
    timer.totalRounds = Math.ceil(duration / timer.intervalSec);
    timer.nextIntervalAt = now + timer.intervalSec * 1000;
  }
  await persistActiveWorkout(true); startTimerTicker();
}

async function timerSkip() {
  if (!state.activeWorkout?.timer) return;
  const timer = state.activeWorkout.timer;
  if (timer.type !== 'rest' && !timer.finished) {
    const ok = await confirmAction('¿Detener el temporizador del protocolo?', 'Detener');
    if (!ok) return;
  }
  if (timer.type !== 'rest' && timer.exerciseId) {
    const exercise = workoutExerciseById(timer.exerciseId);
    if (exercise) exercise.timerCompleted = true;
  }
  state.activeWorkout.timer = null;
  await persistActiveWorkout(true);
}

function beepAndVibrate() {
  try { navigator.vibrate?.([120, 80, 120]); } catch { /* Vibración no disponible */ }
  try {
    const AudioContextClass = window.AudioContext || window.webkitAudioContext;
    if (AudioContextClass) {
      const audio = new AudioContextClass();
      const oscillator = audio.createOscillator();
      const gain = audio.createGain();
      oscillator.type = 'sine'; oscillator.frequency.value = 880;
      gain.gain.setValueAtTime(0.001, audio.currentTime);
      gain.gain.exponentialRampToValueAtTime(0.11, audio.currentTime + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.001, audio.currentTime + 0.24);
      oscillator.connect(gain); gain.connect(audio.destination); oscillator.start(); oscillator.stop(audio.currentTime + 0.25);
      oscillator.onended = () => audio.close();
    }
  } catch { /* Audio puede estar bloqueado por el navegador */ }
}

function startTimerTicker() {
  if (timerInterval) return;
  timerInterval = window.setInterval(async () => {
    const workout = state.activeWorkout;
    if (!workout) { stopTimerTicker(); return; }

    const elapsedDisplay = $('#workout-elapsed');
    if (elapsedDisplay) {
      const elapsedSec = Math.max(0, Math.floor((Date.now() - new Date(workout.startedAt).getTime()) / 1000));
      elapsedDisplay.textContent = fmtDuration(elapsedSec);
    }

    const timer = workout.timer;
    if (!timer || timer.paused || timer.finished) return;
    const now = Date.now();
    const remaining = Math.max(0, Math.ceil((timer.endsAt - now) / 1000));
    if (timer.type === 'emom' && timer.intervalSec && now < timer.endsAt) {
      const expectedRound = Math.min(timer.totalRounds, Math.floor((now - timer.startedAt) / timer.intervalSec / 1000) + 1);
      if (expectedRound > (timer.currentRound || 1)) {
        timer.currentRound = expectedRound;
        timer.nextIntervalAt = timer.startedAt + expectedRound * timer.intervalSec * 1000;
        beepAndVibrate();
        const info = $('#timer-panel .tiny');
        if (info) info.textContent = `Ronda ${timer.currentRound}/${timer.totalRounds} · siguiente intervalo en ${Math.max(0, Math.ceil((timer.nextIntervalAt - now) / 1000))} s`;
      }
    }
    const digits = $('#timer-digits');
    if (digits) digits.textContent = fmtDuration(remaining);
    if (remaining <= 5 && remaining > 0 && remaining !== lastTimerBeepAt) lastTimerBeepAt = remaining;
    if (remaining === 0) {
      if (timer.type === 'rest') {
        workout.timer = null;
        await persistActiveWorkout(false);
        beepAndVibrate(); toast('Descanso terminado. ¡A por la siguiente!', 'success');
        render();
      } else {
        timer.remainingSec = 0; timer.paused = true; timer.finished = true;
        const exercise = workoutExerciseById(timer.exerciseId);
        if (exercise) exercise.timerCompleted = true;
        await persistActiveWorkout(false);
        beepAndVibrate(); toast('Temporizador finalizado. Registra el resultado.', 'success');
        render();
      }
    }
  }, 1000);
}
function stopTimerTicker() {
  if (timerInterval) window.clearInterval(timerInterval);
  timerInterval = null;
}

async function saveProgression(exerciseId, intent, text) {
  const exercise = workoutExerciseById(exerciseId);
  if (!exercise) return;
  const note = String(text || '').trim() || (intent === 'SUBIR' ? 'Subir la carga o progresar repeticiones.' : intent === 'BAJAR' ? 'Reducir la carga si es necesario.' : 'Mantener la carga y consolidar.');
  exercise.progressionIntent = intent;
  exercise.progressionInstruction = note;
  const { plan, session, config } = findConfig(state.activeWorkout.planId, state.activeWorkout.sessionId, exercise.configId);
  if (plan && session && config) {
    config.progressionInstruction = note;
    config.progressionIntent = intent;
    await put('plans', { ...plan, updatedAt: nowISO() });
  }
  const catalog = state.exercises.find(item => item.id === exercise.exerciseId);
  if (catalog) {
    catalog.progressionInstruction = note;
    catalog.progressionIntent = intent;
    catalog.updatedAt = nowISO();
    await put('exercises', catalog);
  }
  await persistActiveWorkout(true);
  closeModal(); toast(`Indicación «${intent.toLowerCase()}» guardada para la próxima sesión.`);
}

function openProgressionForm(exerciseId, intent) {
  const exercise = workoutExerciseById(exerciseId);
  if (!exercise) return;
  const suggested = intent === 'SUBIR' ? 'Subir carga o repeticiones en la próxima sesión.' : intent === 'BAJAR' ? 'Reducir carga en la próxima sesión.' : 'Mantener la carga e intentar mejorar la ejecución.';
  showModal(`Próxima sesión · ${intent}`, `<form id="progression-form" data-form="progression"><input type="hidden" name="exerciseId" value="${exerciseId}"><input type="hidden" name="intent" value="${intent}"><label class="field"><span>Indicación para cuando repitas este ejercicio</span><textarea class="textarea" name="note" rows="3" placeholder="Ej. Subir a 62,5 kg">${escapeHTML(exercise.progressionInstruction || suggested)}</textarea></label></form>`, `<button class="button button-quiet" data-action="close-modal" type="button">Cancelar</button><button class="button" type="submit" form="progression-form">Guardar indicación</button>`);
}

async function discardWorkout() {
  const workout = state.activeWorkout;
  if (!workout) return;
  const ok = await confirmAction(
    `Se descartará «${workout.sessionName}» y se eliminarán todos los datos de este entrenamiento. No aparecerá en el historial y no contará para la rotación de sesiones.`,
    'Descartar entrenamiento'
  );
  if (!ok) return;

  stopTimerTicker();
  await workoutPersistQueue.catch(() => {});
  await remove('workouts', workout.id);
  state.workouts = state.workouts.filter(item => item.id !== workout.id);
  state.activeWorkout = null;
  state.tab = 'train';
  $$('.nav-item').forEach(button => button.classList.toggle('active', button.dataset.tab === 'train'));
  closeModal();
  render();
  toast('Entrenamiento descartado. No se ha guardado en el historial.');
}

async function deleteWorkout(workoutId) {
  const workout = state.workouts.find(item => item.id === workoutId);
  if (!workout || workout.status === 'inProgress') return;
  const ok = await confirmAction(
    `Se borrará definitivamente el entrenamiento «${workout.sessionName || 'Sesión'}» del ${fmtDateTime(workout.startedAt)}. No se modificarán tus planes ni el catálogo de ejercicios.`,
    'Borrar entrenamiento'
  );
  if (!ok) return;

  await remove('workouts', workout.id);
  state.workouts = state.workouts.filter(item => item.id !== workout.id);
  closeModal();
  if (state.tab === 'routines' && state.showHistory) renderHistory();
  else render();
  toast('Entrenamiento borrado del historial.');
}

async function finishWorkout(status) {
  const workout = state.activeWorkout;
  if (!workout) return;
  const done = countWorkoutSets(workout);
  const total = workout.exercises.reduce((sum, item) => sum + (item.sets?.length || 0) + (item.alternativeAttempts || []).reduce((part, attempt) => part + (attempt.sets?.length || 0), 0), 0);
  const durationSec = Math.max(0, Math.floor((Date.now() - new Date(workout.startedAt).getTime()) / 1000));
  workout.status = status;
  workout.endedAt = nowISO();
  workout.durationSec = durationSec;
  workout.timer = null;
  workout.completedSetCount = done;
  workout.plannedSetCount = total;
  workout.volume = workoutVolume(workout);
  await put('workouts', workout);
  stopTimerTicker();
  await reloadData();
  closeModal();
  const saved = state.workouts.find(item => item.id === workout.id);
  state.activeWorkout = null;
  state.selectedSessionId = null;
  state.tab = 'train';
  $$('.nav-item').forEach(button => button.classList.toggle('active', button.dataset.tab === 'train'));
  renderWorkoutSummary(saved);
}

function openFinishDialog() {
  const workout = state.activeWorkout;
  if (!workout) return;
  const done = countWorkoutSets(workout);
  const total = workout.exercises.reduce((sum, item) => sum + (item.sets?.length || 0) + (item.alternativeAttempts || []).reduce((part, attempt) => part + (attempt.sets?.length || 0), 0), 0);
  showModal('Finalizar entrenamiento', `<div class="grid-3"><div class="stat"><div class="stat-value">${done}</div><div class="stat-label">Series realizadas</div></div><div class="stat"><div class="stat-value">${workout.exercises.length}</div><div class="stat-label">Ejercicios</div></div><div class="stat"><div class="stat-value">${fmtDuration((Date.now() - new Date(workout.startedAt).getTime()) / 1000)}</div><div class="stat-label">Duración</div></div></div><p class="small muted top-space">Puedes guardar la sesión como completa aunque queden ejercicios sin marcar, o como parcial para que no altere la rotación propuesta.</p>`, `<button class="button button-quiet" data-action="close-modal" type="button">Seguir entrenando</button><button class="button button-secondary" data-action="finish-partial" type="button">Guardar parcial</button><button class="button" data-action="finish-complete" type="button">Completar</button>`);
}

function renderWorkoutSummary(workout) {
  const completedExercises = (workout.exercises || []).filter(exercise => exercise.modality === 'traditional' || exercise.modality === 'isometric' ? (exercise.sets || []).some(set => set.done) : !!exercise.result).length;
  const volume = workoutVolume(workout);
  const previous = state.workouts.filter(item => item.id !== workout.id && item.planId === workout.planId && item.sessionId === workout.sessionId && item.status === 'completed').sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt))[0];
  const previousVolume = previous ? workoutVolume(previous) : null;
  showModal('Entrenamiento guardado', `
    <div class="grid-2"><div class="stat"><div class="stat-value">${fmtDuration(workout.durationSec)}</div><div class="stat-label">Duración</div></div><div class="stat"><div class="stat-value">${countWorkoutSets(workout)}</div><div class="stat-label">Series realizadas</div></div><div class="stat"><div class="stat-value">${completedExercises}</div><div class="stat-label">Ejercicios con registro</div></div><div class="stat"><div class="stat-value">${fmt(volume, 0)} kg</div><div class="stat-label">Volumen tradicional</div></div></div>
    <div class="divider"></div><div class="details-list"><span>Fecha</span><span>${fmtDateTime(workout.startedAt)}</span><span>Plan</span><span>${escapeHTML(workout.planName)}</span><span>Sesión</span><span>${escapeHTML(workout.sessionName)}</span><span>Estado</span><span>${workout.status === 'completed' ? 'Completo' : 'Parcial'}</span>${previousVolume !== null ? `<span>Volumen anterior</span><span>${fmt(previousVolume, 0)} kg</span><span>Diferencia</span><span>${fmt(volume - previousVolume, 0)} kg</span>` : ''}</div>
  `, `<button class="button button-quiet" data-action="close-modal" type="button">Cerrar</button><button class="button" data-action="go-history" type="button">Ver historial</button>`);
}

function openWorkoutDetail(workoutId) {
  const workout = state.workouts.find(item => item.id === workoutId);
  if (!workout) return;
  const items = (workout.exercises || []).map((exercise, index) => {
    const doneSets = (exercise.sets || []).filter(set => set.done);
    const result = exercise.modality === 'traditional' || exercise.modality === 'isometric' ?
      doneSets.map(set => `${exercise.modality === 'isometric' ? set.seconds + ' s' : set.reps + ' rep'} × ${set.weight || 0} kg`).join(' · ') :
      Object.entries(exercise.result || {}).filter(([key, value]) => key !== 'savedAt' && value !== '').map(([key, value]) => `${key}: ${value}`).join(' · ');
    const attemptRows = (exercise.alternativeAttempts || []).map(attempt => `<span>Tramo anterior: ${escapeHTML(attempt.snapshot?.name || 'Ejercicio')} · ${escapeHTML(attempt.summary || 'Sin series marcadas')}</span>`).join('');
    const alternativeNote = exercise.exerciseId !== exercise.plannedExerciseId ? `<span>Alternativa a ${escapeHTML(exercise.plannedSnapshot?.name || 'ejercicio previsto')}</span>` : '';
    return `<div class="history-row"><div class="history-row-main"><strong>${index + 1}. ${escapeHTML(exercise.snapshot?.name || 'Ejercicio')}</strong><span>${escapeHTML(MODALITY_LABELS[exercise.modality] || exercise.modality)} · ${escapeHTML(result || 'Sin resultado')}</span>${alternativeNote}${attemptRows}${exercise.comment ? `<span>${escapeHTML(exercise.comment)}</span>` : ''}</div></div>`;
  }).join('');
  showModal('Detalle del entrenamiento', `<div class="details-list"><span>Fecha</span><span>${fmtDateTime(workout.startedAt)}</span><span>Duración</span><span>${fmtDuration(workout.durationSec)}</span><span>Plan</span><span>${escapeHTML(workout.planName)}</span><span>Sesión</span><span>${escapeHTML(workout.sessionName)}</span><span>Volumen</span><span>${fmt(workoutVolume(workout), 0)} kg</span></div><div class="divider"></div>${items}`, `<button class="button button-quiet" data-action="close-modal" type="button">Cerrar</button><button class="button button-danger" data-action="delete-workout" data-id="${workout.id}" type="button">Borrar entrenamiento</button>`);
}

async function openSettings() {
  const persisted = await navigator.storage?.persisted?.().catch(() => false);
  const inProgress = state.workouts.filter(workout => workout.status === 'inProgress').length;
  showModal('Ajustes y copias', `
    <div class="stack">
      <div class="card card-soft"><div class="row row-between"><div><strong class="small">Datos locales</strong><p class="tiny muted top-space">Planes: ${state.plans.length} · Ejercicios: ${state.exercises.length} · Entrenamientos: ${state.workouts.length} · Medidas: ${state.measurements.length}</p></div><span class="pill ${persisted ? 'pill-green' : 'pill-orange'}">${persisted ? 'PERSISTENTE' : 'LOCAL'}</span></div><p class="tiny muted top-space">Los datos se guardan en IndexedDB de este navegador y dispositivo. No se envían a ningún servidor.</p><button class="button button-quiet button-small top-space" data-action="persist-storage">Solicitar almacenamiento persistente</button></div>
      <div class="stack-tight"><button class="button button-block" data-action="export-json">↓ Exportar copia completa (JSON)</button><label class="button button-secondary button-block" for="backup-file-input">↑ Importar copia de seguridad (JSON)</label><input id="backup-file-input" type="file" accept=".json,application/json" class="hidden"></div>
      <div class="section-heading"><h3>Exportar a Excel / CSV</h3></div>
      <div class="grid-2"><button class="button button-quiet" data-action="export-csv" data-format="workouts">Entrenamientos</button><button class="button button-quiet" data-action="export-csv" data-format="sets">Series</button><button class="button button-quiet" data-action="export-csv" data-format="weight">Peso</button><button class="button button-quiet" data-action="export-csv" data-format="measurements">Medidas</button></div>
      <div class="divider"></div>
      <div class="row row-between"><span class="small muted">Versión de aplicación</span><strong class="small">${APP_VERSION}</strong></div>
      <div class="row row-between"><span class="small muted">Sesiones en curso</span><strong class="small">${inProgress}</strong></div>
      <button class="button button-quiet button-block" data-action="install-app">Instalar / añadir a pantalla de inicio</button>
      <p class="tiny muted">La app no utiliza cuentas, publicidad, servicios externos ni bibliotecas CDN.</p>
    </div>`, `<button class="button button-quiet" data-action="close-modal">Cerrar</button>`);
}

async function exportBackup() {
  const data = await readAllStores();
  const backup = {
    format: 'GymTrackerBackup', formatVersion: BACKUP_FORMAT_VERSION,
    appVersion: APP_VERSION, exportedAt: nowISO(), data
  };
  const date = todayISO();
  downloadBlob(new Blob([JSON.stringify(backup, null, 2)], { type: 'application/json;charset=utf-8' }), `GymTracker_backup_${date}.json`);
  toast('Copia de seguridad exportada.');
}

async function importBackupFile(file) {
  if (!file) return;
  let parsed;
  try { parsed = JSON.parse(await file.text()); }
  catch { throw new Error('El archivo no contiene JSON válido.'); }
  validateBackup(parsed);
  const counts = STORE_NAMES.map(store => `${store}: ${parsed.data[store].length}`).join(' · ');
  const ok = await confirmAction(`La importación sustituirá todos los datos actuales por los de esta copia (${counts}). La acción no se puede deshacer. ¿Continuar?`, 'Sustituir datos');
  if (!ok) return;
  await replaceAllStores(parsed.data);
  state.routinePlanId = null; state.showHistory = false;
  await reloadData();
  closeModal();
  toast('Copia restaurada correctamente.');
  render();
}

function exportCSV(format) {
  let rows = [], columns = [], filename = '';
  if (format === 'workouts') {
    rows = state.workouts.filter(item => item.status !== 'inProgress').sort((a, b) => new Date(a.startedAt) - new Date(b.startedAt));
    columns = [
      { label: 'Fecha inicio', value: row => row.startedAt }, { label: 'Fecha fin', value: row => row.endedAt },
      { label: 'Plan', value: 'planName' }, { label: 'Sesión', value: 'sessionName' }, { label: 'Estado', value: 'status' },
      { label: 'Duración s', value: 'durationSec' }, { label: 'Series realizadas', value: countWorkoutSets },
      { label: 'Volumen kg', value: workoutVolume }
    ]; filename = 'GymTracker_entrenamientos.csv';
  } else if (format === 'sets') {
    rows = state.workouts.flatMap(workout => (workout.exercises || []).flatMap(exercise => {
      const segments = [...(exercise.alternativeAttempts || []), exercise];
      return segments.flatMap(segment => {
        const completedSets = (segment.sets || []).filter(set => set.done);
        if (completedSets.length) return completedSets.map(set => ({
          date: workout.startedAt, plan: workout.planName, session: workout.sessionName, exercise: segment.snapshot?.name || '',
          modality: segment.modality, set: (set.order ?? 0) + 1, reps: set.reps, seconds: set.seconds, weight: set.weight,
          exerciseComment: segment.comment || '', rounds: '', extraReps: '', durationSec: '', distanceKm: '', speed: '', pace: '', resistance: '', workoutStatus: workout.status
        }));
        if (segment.result) return [{
          date: workout.startedAt, plan: workout.planName, session: workout.sessionName, exercise: segment.snapshot?.name || '',
          modality: segment.modality, set: 'resultado', reps: segment.result.targetReps ?? segment.result.actualReps ?? '', seconds: segment.result.actualSeconds ?? '',
          weight: segment.result.weight ?? '', exerciseComment: segment.comment || '', rounds: segment.result.roundsDone ?? '', extraReps: segment.result.extraReps ?? '',
          durationSec: segment.result.durationSec ?? '', distanceKm: segment.result.distanceKm ?? segment.result.actualDistanceKm ?? '',
          speed: segment.result.speed ?? '', pace: segment.result.pace ?? '', resistance: segment.result.resistance ?? '', workoutStatus: workout.status
        }];
        return [];
      });
    }));
    columns = ['date', 'plan', 'session', 'exercise', 'modality', 'set', 'reps', 'seconds', 'weight', 'exerciseComment', 'rounds', 'extraReps', 'durationSec', 'distanceKm', 'speed', 'pace', 'resistance', 'workoutStatus'].map(key => ({ label: key, value: key }));
    filename = 'GymTracker_series.csv';
  } else if (format === 'weight') {
    rows = state.measurements.filter(item => num(item.weight) !== null).sort((a, b) => new Date(a.date) - new Date(b.date));
    columns = [{ label: 'Fecha', value: 'date' }, { label: 'Peso kg', value: 'weight' }]; filename = 'GymTracker_peso.csv';
  } else if (format === 'measurements') {
    rows = state.measurements.sort((a, b) => new Date(a.date) - new Date(b.date));
    const keys = ['date', 'weight', 'height', 'abdomen', 'waist', 'neck', 'hip', 'chest', 'shoulders', 'armRight', 'armLeft', 'forearmRight', 'forearmLeft', 'thighRight', 'thighLeft', 'calfRight', 'calfLeft'];
    columns = keys.map(key => ({ label: key, value: key }));
    columns.push({ label: 'US Navy %', value: row => row.navy?.percent ?? '' }, { label: 'Masa grasa kg', value: row => row.navy?.fatMassKg ?? '' }, { label: 'Masa libre kg', value: row => row.navy?.leanMassKg ?? '' });
    filename = 'GymTracker_medidas.csv';
  }
  const csv = toCSV(rows, columns, ';');
  downloadBlob(new Blob([csv], { type: 'text/csv;charset=utf-8' }), filename);
  toast(`CSV exportado: ${rows.length} registros.`);
}

async function persistStorage() {
  if (!navigator.storage?.persist) { toast('Este navegador no permite solicitar almacenamiento persistente.', 'error'); return; }
  const result = await navigator.storage.persist();
  toast(result ? 'El navegador ha concedido almacenamiento persistente.' : 'El navegador no ha concedido almacenamiento persistente.', result ? 'success' : 'error', 4000);
}

async function installApp() {
  if (state.deferredInstall) {
    state.deferredInstall.prompt();
    const choice = await state.deferredInstall.userChoice;
    state.deferredInstall = null;
    toast(choice.outcome === 'accepted' ? 'Instalación aceptada.' : 'Instalación cancelada.');
    return;
  }
  showModal('Instalar GymTracker', `<p class="small muted">En Chrome para Android, abre el menú ⋮ y elige «Instalar aplicación» o «Añadir a pantalla de inicio» cuando aparezca. Debes abrir la app desde una dirección HTTPS (por ejemplo, GitHub Pages).</p><p class="tiny muted">La instalación no copia ni mueve tus datos: permanecen en el almacenamiento del navegador de este dispositivo y origen.</p>`, `<button class="button" data-action="close-modal">Entendido</button>`);
}

function showMeasurementDetail(id) {
  const record = state.measurements.find(item => item.id === id);
  if (!record) return;
  const labels = [['weight', 'Peso', 'kg'], ['height', 'Altura', 'cm'], ['abdomen', 'Abdomen', 'cm'], ['waist', 'Cintura', 'cm'], ['neck', 'Cuello', 'cm'], ['hip', 'Cadera', 'cm'], ['chest', 'Pecho', 'cm'], ['shoulders', 'Hombros', 'cm'], ['armRight', 'Brazo derecho', 'cm'], ['armLeft', 'Brazo izquierdo', 'cm'], ['forearmRight', 'Antebrazo derecho', 'cm'], ['forearmLeft', 'Antebrazo izquierdo', 'cm'], ['thighRight', 'Muslo derecho', 'cm'], ['thighLeft', 'Muslo izquierdo', 'cm'], ['calfRight', 'Pantorrilla derecha', 'cm'], ['calfLeft', 'Pantorrilla izquierda', 'cm']];
  const values = labels.filter(([key]) => record[key] !== null && record[key] !== undefined && record[key] !== '').map(([key, label, unit]) => `<span>${label}</span><span>${fmt(record[key], 1)} ${unit}</span>`).join('');
  const navy = record.navy ? `<div class="divider"></div><div class="details-list"><span>Grasa estimada US Navy</span><strong>${fmt(record.navy.percent, 1)}%</strong><span>Variante</span><span>${record.navy.sex === 'female' ? 'Femenina' : 'Masculina'}</span>${record.navy.fatMassKg !== null ? `<span>Masa grasa estimada</span><span>${fmt(record.navy.fatMassKg, 1)} kg</span><span>Masa libre estimada</span><span>${fmt(record.navy.leanMassKg, 1)} kg</span>` : ''}</div>` : '';
  showModal('Medición corporal', `<p class="small muted">${fmtDate(record.date)}</p><div class="details-list">${values || '<span>Sin medidas</span>'}</div>${navy}`, `<button class="button button-quiet" data-action="close-modal">Cerrar</button>`);
}

async function handleSubmit(event) {
  const form = event.target.closest('form[data-form]');
  if (!form) return;
  event.preventDefault();
  try {
    const kind = form.dataset.form;
    if (kind === 'plan') await savePlanForm(form);
    else if (kind === 'session') await saveSessionForm(form);
    else if (kind === 'exercise-config') await saveExerciseConfigForm(form);
    else if (kind === 'weight') {
      const data = new FormData(form);
      const date = String(data.get('date') || todayISO());
      const weight = num(data.get('weight'));
      if (!(weight >= 20 && weight <= 400)) throw new Error('Introduce un peso entre 20 y 400 kg.');
      const existing = state.measurements.find(item => item.date === date);
      const record = { ...(existing || {}), id: existing?.id || uid(), date, weight, updatedAt: nowISO(), createdAt: existing?.createdAt || nowISO() };
      await put('measurements', record);
      await reloadData(); render(); toast('Peso guardado.');
    } else if (kind === 'measure') {
      const data = new FormData(form);
      const date = String(data.get('date') || todayISO());
      const existing = state.measurements.find(item => item.date === date);
      const fields = ['weight', 'height', 'abdomen', 'waist', 'neck', 'hip', 'chest', 'shoulders', 'armRight', 'armLeft', 'forearmRight', 'forearmLeft', 'thighRight', 'thighLeft', 'calfRight', 'calfLeft'];
      const values = {};
      for (const key of fields) {
        const value = num(data.get(key));
        if (value !== null) {
          if (value <= 0 || value > 500) throw new Error(`El valor de ${key} no es válido.`);
          values[key] = value;
        } else if (existing && existing[key] !== undefined) values[key] = existing[key];
      }
      if (!Object.values(values).some(value => num(value) !== null)) throw new Error('Introduce al menos una medida.');
      await put('measurements', { ...(existing || {}), ...values, id: existing?.id || uid(), date, createdAt: existing?.createdAt || nowISO(), updatedAt: nowISO() });
      await reloadData(); render(); toast('Medidas guardadas.');
    } else if (kind === 'navy') {
      const data = new FormData(form);
      const sex = String(data.get('sex'));
      const heightCm = num(data.get('heightCm'));
      const waistCm = num(data.get('waistCm'));
      const neckCm = num(data.get('neckCm'));
      const hipCm = num(data.get('hipCm'));
      const weightKg = num(data.get('weightKg'));
      const percent = navyBodyFat({ sex, heightCm, waistCm, neckCm, hipCm });
      if (weightKg !== null && !(weightKg >= 20 && weightKg <= 400)) throw new Error('El peso debe estar entre 20 y 400 kg.');
      const date = String(data.get('date') || todayISO());
      const existing = state.measurements.find(item => item.date === date);
      const record = {
        ...(existing || {}), id: existing?.id || uid(), date,
        height: heightCm, neck: neckCm,
        ...(sex === 'male' ? { abdomen: waistCm } : { waist: waistCm, hip: hipCm }),
        ...(weightKg !== null ? { weight: weightKg } : {}),
        navy: { sex, percent, fatMassKg: weightKg === null ? null : round(weightKg * percent / 100, 2), leanMassKg: weightKg === null ? null : round(weightKg * (1 - percent / 100), 2), calculatedAt: nowISO() },
        createdAt: existing?.createdAt || nowISO(), updatedAt: nowISO()
      };
      await put('measurements', record);
      state.navySex = sex;
      await setSetting('navySex', sex);
      await reloadData(); render(); toast(`Grasa estimada: ${fmt(percent, 1)}%.`);
    } else if (kind === 'progression') {
      const data = new FormData(form);
      await saveProgression(String(data.get('exerciseId')), String(data.get('intent')), String(data.get('note')));
    }
  } catch (error) {
    toast(error.message || 'No se pudo guardar el formulario.', 'error', 4500);
  }
}

function updateNavyFields() {
  const sex = $('#navy-sex')?.value || 'male';
  state.navySex = sex;
  const field = $('#navy-hip-field');
  field?.classList.toggle('hidden', sex !== 'female');
  const hipInput = $('input[name="hipCm"]', $('#navy-form'));
  if (hipInput) hipInput.required = sex === 'female';
  const label = $('#navy-waist-label');
  if (label) label.textContent = sex === 'male' ? 'Abdomen (ombligo) (cm)' : 'Cintura (cm)';
  const waistInput = $('input[name="waistCm"]', $('#navy-form'));
  const latest = latestMeasurementValues();
  if (waistInput) waistInput.value = sex === 'male' ? (latest.abdomen ?? '') : (latest.waist ?? '');
  if (hipInput && sex === 'female') hipInput.value = latest.hip ?? '';
}

async function handleAppClick(event) {
  const button = event.target.closest('[data-action]');
  if (!button) return;
  const action = button.dataset.action;
  const id = button.dataset.id;
  try {
    switch (action) {
      case 'create-plan': openPlanForm(); break;
      case 'edit-plan': openPlanForm(id); break;
      case 'manage-plan': state.routinePlanId = id; state.showHistory = false; render(); break;
      case 'activate-plan': await activatePlan(id); break;
      case 'duplicate-plan': await duplicatePlan(id); break;
      case 'archive-plan': await archivePlan(id, true); break;
      case 'unarchive-plan': await archivePlan(id, false); break;
      case 'delete-plan': await deletePlan(id); break;
      case 'create-session': openSessionForm(button.dataset.planId); break;
      case 'edit-session': openSessionForm(button.dataset.planId, button.dataset.sessionId); break;
      case 'move-session': await moveItemInPlan(button.dataset.planId, button.dataset.sessionId, null, Number(button.dataset.direction)); break;
      case 'delete-session': await deleteSession(button.dataset.planId, button.dataset.sessionId); break;
      case 'duplicate-session': await duplicateSession(button.dataset.planId, button.dataset.sessionId); break;
      case 'add-exercise': openExerciseConfigForm(button.dataset.planId, button.dataset.sessionId); break;
      case 'edit-exercise': openExerciseConfigForm(button.dataset.planId, button.dataset.sessionId, button.dataset.configId); break;
      case 'move-exercise': await moveItemInPlan(button.dataset.planId, button.dataset.sessionId, button.dataset.configId, Number(button.dataset.direction)); break;
      case 'remove-exercise': await removeExerciseConfig(button.dataset.planId, button.dataset.sessionId, button.dataset.configId); break;
      case 'select-session': state.selectedSessionId = id; renderTrain(); break;
      case 'start-workout': await startWorkout(button.dataset.sessionId); break;
      case 'change-workout-exercise': openWorkoutAlternatives(button.dataset.exerciseId); break;
      case 'select-workout-alternative': await switchWorkoutExercise(button.dataset.exerciseId, button.dataset.alternativeId); break;
      case 'create-alternative-catalog': await addAlternativeToCatalog(); break;
      case 'go-routines': setTab('routines'); break;
      case 'go-history':
        closeModal(); state.routinePlanId = null; state.showHistory = true;
        state.tab = 'routines'; $$('.nav-item').forEach(item => item.classList.toggle('active', item.dataset.tab === 'routines')); render(); break;
      case 'show-history': state.showHistory = true; renderHistory(); break;
      case 'back-plans': state.routinePlanId = null; renderRoutines(); break;
      case 'back-routines': state.showHistory = false; state.routinePlanId = null; renderRoutines(); break;
      case 'go-history-from-routines': state.showHistory = true; renderHistory(); break;
      case 'save-and-exit':
        await persistActiveWorkout(false); state.tab = 'routines'; state.showHistory = false;
        $$('.nav-item').forEach(item => item.classList.toggle('active', item.dataset.tab === 'routines')); render(); toast('Entrenamiento guardado. Puedes reanudarlo desde Entrenar.'); break;
      case 'discard-workout': await discardWorkout(); break;
      case 'finish-workout': openFinishDialog(); break;
      case 'finish-complete': await finishWorkout('completed'); break;
      case 'finish-partial': await finishWorkout('partial'); break;
      case 'toggle-set': await toggleWorkoutSet(button.dataset.exerciseId, button.dataset.setId); break;
      case 'add-workout-set': await addWorkoutSet(button.dataset.exerciseId); break;
      case 'remove-workout-set': await removeWorkoutSet(button.dataset.exerciseId, button.dataset.setId); break;
      case 'save-special': await saveSpecialExercise(button.dataset.exerciseId); break;
      case 'start-protocol': await startProtocolTimer(button.dataset.exerciseId, button.dataset.timerType); break;
      case 'start-hold-timer': await startHoldTimer(button.dataset.exerciseId, button.dataset.timerType || 'isometric'); break;
      case 'timer-toggle': await timerToggle(); break;
      case 'timer-reset': await timerReset(); break;
      case 'timer-adjust': await timerAdjust(); break;
      case 'timer-skip': await timerSkip(); break;
      case 'progression': openProgressionForm(button.dataset.exerciseId, button.dataset.intent); break;
      case 'exercise-menu': {
        const exercise = workoutExerciseById(button.dataset.exerciseId);
        if (!exercise) break;
        showModal(exercise.snapshot?.name || 'Ejercicio', `<p class="small muted">Opciones del ejercicio durante esta sesión.</p><div class="stack"><button class="button button-secondary button-block" data-action="add-workout-set" data-exercise-id="${exercise.id}">＋ Añadir una serie</button><button class="button button-danger button-block" data-action="clear-exercise" data-exercise-id="${exercise.id}">Restablecer registro de este ejercicio</button></div>`, `<button class="button button-quiet" data-action="close-modal">Cerrar</button>`);
        break;
      }
      case 'clear-exercise': {
        const exercise = workoutExerciseById(button.dataset.exerciseId);
        if (!exercise) break;
        const ok = await confirmAction('Se desmarcarán todas las series y se borrará el resultado de este ejercicio en el entrenamiento actual.', 'Restablecer');
        if (!ok) break;
        exercise.sets = (exercise.sets || []).map(set => ({ ...set, done: false, doneAt: null }));
        exercise.result = null; exercise.timerCompleted = false;
        if (state.activeWorkout.timer?.exerciseId === exercise.id) state.activeWorkout.timer = null;
        closeModal(); await persistActiveWorkout(true); toast('Registro del ejercicio restablecido.');
        break;
      }
      case 'workout-detail': openWorkoutDetail(id); break;
      case 'delete-workout': await deleteWorkout(id); break;
      case 'measurement-detail': showMeasurementDetail(id); break;
      case 'weight-range': state.evolutionRange = button.dataset.range; renderEvolution(); break;
      case 'export-json': await exportBackup(); break;
      case 'export-csv': exportCSV(button.dataset.format); break;
      case 'persist-storage': await persistStorage(); break;
      case 'install-app': await installApp(); break;
      case 'close-modal': closeModal(); break;
      case 'config-add-set': addConfigSet(); break;
      case 'config-remove-set': removeConfigSet(Number(button.dataset.index)); break;
    }
  } catch (error) {
    console.error(error);
    toast(error.message || 'Se ha producido un error.', 'error', 4500);
  }
}

async function handleAppChange(event) {
  const target = event.target;
  try {
    if (target.name === 'alternativeExerciseIds') {
      const form = target.closest('#exercise-config-form');
      if (form) {
        let selectedIds = [];
        try { selectedIds = JSON.parse(form.dataset.alternativeIds || '[]'); } catch { selectedIds = []; }
        if (!Array.isArray(selectedIds)) selectedIds = [];
        const next = new Set(selectedIds);
        if (target.checked) next.add(target.value); else next.delete(target.value);
        form.dataset.alternativeIds = JSON.stringify([...next]);
      }
      return;
    }
    if (target.id === 'exercise-modality' || target.id === 'double-progression-enabled') { toggleExerciseModalFields(); return; }
    if (target.id === 'catalog-exercise-select') {
      const exercise = state.exercises.find(item => item.id === target.value);
      if (exercise) $('#exercise-modality').value = exercise.modality;
      toggleExerciseModalFields(); return;
    }
    if (target.id === 'navy-sex') { updateNavyFields(); await setSetting('navySex', target.value); return; }
    if (target.id === 'history-exercise-select') { state.historyExerciseId = target.value; renderHistory(); return; }
    if (target.id === 'measure-metric-select') { state.measurementMetric = target.value; renderEvolution(); return; }
    if (target.id === 'backup-file-input') {
      const file = target.files?.[0];
      if (file) await importBackupFile(file);
      target.value = '';
      return;
    }
    if (target.dataset.action === 'set-field') {
      await updateWorkoutSetField(target.dataset.exerciseId, target.dataset.setId, target.dataset.field, target.value); return;
    }
    if (target.dataset.action === 'special-field') {
      await updateSpecialField(target.dataset.exerciseId, target.dataset.field, target.value); return;
    }
    if (target.dataset.action === 'exercise-comment') {
      await updateExerciseComment(target.dataset.exerciseId, target.value); return;
    }
  } catch (error) {
    console.error(error); toast(error.message || 'No se pudo guardar el cambio.', 'error');
  }
}

function setupNavigation() {
  $$('.nav-item').forEach(button => button.addEventListener('click', () => setTab(button.dataset.tab)));
  $('#menu-button').addEventListener('click', openSettings);
  app.addEventListener('click', handleAppClick);
  modal.addEventListener('click', handleAppClick);
  document.addEventListener('change', handleAppChange);
  document.addEventListener('submit', handleSubmit);
}

async function setupServiceWorker() {
  if (!('serviceWorker' in navigator) || !/^https?:$/.test(location.protocol)) return;
  try {
    const registration = await navigator.serviceWorker.register('./sw.js', { scope: './' });
    if (registration.waiting) showUpdateBanner(registration.waiting);
    registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      worker?.addEventListener('statechange', () => {
        if (worker.state === 'installed' && navigator.serviceWorker.controller) showUpdateBanner(worker);
      });
    });
    navigator.serviceWorker.addEventListener('controllerchange', () => window.location.reload());
  } catch (error) {
    console.warn('Service Worker no disponible:', error);
  }
}

function showUpdateBanner(worker) {
  state.waitingWorker = worker;
  $('#update-banner').hidden = false;
}

function setupPWAInstall() {
  window.addEventListener('beforeinstallprompt', event => {
    event.preventDefault();
    state.deferredInstall = event;
  });
  window.addEventListener('appinstalled', () => {
    state.deferredInstall = null;
    toast('GymTracker instalada.');
  });
  $('#update-button').addEventListener('click', () => {
    if (state.waitingWorker) state.waitingWorker.postMessage({ type: 'SKIP_WAITING' });
  });
}

async function init() {
  try {
    await openDB();
    await reloadData();
    state.navySex = state.settings.navySex || 'male';
    setupNavigation();
    setupPWAInstall();
    render();
    setupServiceWorker();
    if (navigator.storage?.persisted) {
      navigator.storage.persisted().then(persisted => {
        if (!persisted) console.info('El almacenamiento no está marcado como persistente; utiliza la copia JSON regularmente.');
      }).catch(() => {});
    }
  } catch (error) {
    console.error(error);
    app.innerHTML = `<div class="empty-state"><div class="empty-icon">!</div><h3>No se pudo iniciar GymTracker</h3><p>${escapeHTML(error.message || 'Error desconocido.')}</p><p class="tiny muted">Comprueba que el navegador permita IndexedDB y que la app se haya abierto desde HTTPS o localhost.</p></div>`;
  }
}

window.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'hidden' && state.activeWorkout) persistActiveWorkout(false).catch(error => console.error(error));
});
window.addEventListener('pagehide', () => {
  if (state.activeWorkout) persistActiveWorkout(false).catch(error => console.error(error));
});

init();
