import assert from 'node:assert/strict';
import {
  navyBodyFat, workoutVolume, countWorkoutSets, averageMoving, validateBackup,
  toCSV, fmtDuration, fmt, todayISO, lastCompletedExercise, isRepRangeAchieved
} from '../utils.js';

let passed = 0;
function test(name, fn) {
  try { fn(); passed += 1; process.stdout.write(`✓ ${name}\n`); }
  catch (error) { process.stderr.write(`✗ ${name}\n${error.stack}\n`); process.exitCode = 1; }
}

test('US Navy masculina calcula un resultado plausible', () => {
  const value = navyBodyFat({ sex: 'male', heightCm: 189, waistCm: 91.3, neckCm: 40 });
  assert.ok(value > 10 && value < 25);
  assert.equal(value, 17.9);
});

test('US Navy femenina exige cadera y calcula con sus cuatro medidas', () => {
  assert.throws(() => navyBodyFat({ sex: 'female', heightCm: 165, waistCm: 75, neckCm: 32 }), /cadera/i);
  const value = navyBodyFat({ sex: 'female', heightCm: 165, waistCm: 75, hipCm: 100, neckCm: 32 });
  assert.ok(value > 10 && value < 45);
});

test('US Navy valida entradas y diferencias de circunferencia', () => {
  assert.throws(() => navyBodyFat({ sex: 'male', heightCm: 0, waistCm: 90, neckCm: 40 }));
  assert.throws(() => navyBodyFat({ sex: 'male', heightCm: 180, waistCm: 35, neckCm: 40 }));
});

test('Volumen tradicional suma solo series confirmadas', () => {
  const workout = { exercises: [
    { modality: 'traditional', sets: [{ done: true, reps: 10, weight: 50 }, { done: true, reps: 8, weight: 55 }, { done: false, reps: 9, weight: 60 }] },
    { modality: 'isometric', sets: [{ done: true, reps: 30, weight: 10 }] },
    { modality: 'cardio', sets: [{ done: true, reps: 20, weight: 100 }] }
  ] };
  assert.equal(workoutVolume(workout), 940);
  assert.equal(countWorkoutSets(workout), 4);
});

test('Media móvil calcula por ventana temporal de siete días', () => {
  const result = averageMoving([
    { date: '2026-01-01', value: 10 },
    { date: '2026-01-03', value: 12 },
    { date: '2026-01-09', value: 14 }
  ]);
  assert.deepEqual(result.map(item => item.average), [null, 11, 13]);
});

test('Validador acepta copia completa y rechaza estructuras incompletas', () => {
  const backup = { format: 'GymTrackerBackup', formatVersion: 1, data: {
    exercises: [], plans: [], workouts: [], measurements: [], settings: []
  } };
  assert.equal(validateBackup(backup), true);
  assert.throws(() => validateBackup({ ...backup, data: { plans: [] } }), /incompleta/i);
  assert.throws(() => validateBackup({ ...backup, formatVersion: 99 }), /compatible/i);
});

test('Validador comprueba estructura anidada y rechaza identificadores inyectados', () => {
  const backup = { format: 'GymTrackerBackup', formatVersion: 1, data: {
    exercises: [{ id: 'ex1', name: 'Press banca', modality: 'traditional' }],
    plans: [{ id: 'p1', name: 'Fuerza', status: 'active', sessions: [{ id: 's1', name: 'A', exercises: [
      { id: 'cfg1', exerciseId: 'ex1', modality: 'traditional', sets: [{ id: 'rs1' }] }
    ] }] }],
    workouts: [{ id: 'w1', planId: 'p1', sessionId: 's1', status: 'completed', startedAt: '2026-01-01T10:00:00.000Z', exercises: [
      { id: 'we1', exerciseId: 'ex1', configId: 'cfg1', modality: 'traditional', sets: [{ id: 'ws1' }] }
    ] }],
    measurements: [{ id: 'm1', date: '2026-01-01', weight: 90 }],
    settings: [{ key: 'navySex', value: 'male' }]
  } };
  assert.equal(validateBackup(backup), true);
  const malicious = structuredClone(backup);
  malicious.data.plans[0].sessions[0].exercises[0].id = '<svg/onload=alert(1)>';
  assert.throws(() => validateBackup(malicious), /no válida|identificador/i);
  const incomplete = structuredClone(backup);
  delete incomplete.data.workouts[0].exercises[0].sets;
  assert.throws(() => validateBackup(incomplete), /estructura no válida/i);
  const invalidModality = structuredClone(backup);
  invalidModality.data.exercises[0].modality = 'fake';
  assert.throws(() => validateBackup(invalidModality), /datos no válidos/i);
});

test('todayISO conserva el formato de fecha ISO local', () => {
  assert.match(todayISO(), /^\d{4}-\d{2}-\d{2}$/);
});

test('CSV escapa comillas y neutraliza fórmulas de hoja de cálculo', () => {
  const csv = toCSV([{ name: 'Press "A"', note: '=HYPERLINK("x")' }], [
    { label: 'Nombre', value: 'name' }, { label: 'Nota', value: 'note' }
  ]);
  assert.ok(csv.startsWith('\uFEFF'));
  assert.ok(csv.includes('"Press ""A"""'));
  assert.ok(csv.includes("'=HYPERLINK"));
});

test('Formato de duración y decimales localizado', () => {
  assert.equal(fmtDuration(3661), '1:01:01');
  assert.equal(fmtDuration(65), '1:05');
  assert.equal(fmt(12.5, 1), '12,5');
});



test('Los cambios de ejercicio conservan los segmentos anteriores en series y volumen', () => {
  const workout = { exercises: [{
    modality: 'traditional',
    alternativeAttempts: [{ exerciseId: 'bench', modality: 'traditional', sets: [{ done: true, reps: 8, weight: 60 }] }],
    exerciseId: 'db-bench',
    sets: [{ done: true, reps: 10, weight: 22.5 }]
  }] };
  assert.equal(countWorkoutSets(workout), 2);
  assert.equal(workoutVolume(workout), 480 + 225);
});

test('El último rendimiento se encuentra también en un tramo anterior de una sustitución', () => {
  const workout = { status: 'completed', startedAt: '2026-01-02T10:00:00.000Z', exercises: [{
    exerciseId: 'db-bench', modality: 'traditional', sets: [{ done: true, reps: 10, weight: 22.5 }],
    alternativeAttempts: [{ exerciseId: 'bench', modality: 'traditional', sets: [{ done: true, reps: 8, weight: 60 }] }]
  }] };
  const found = lastCompletedExercise([workout], 'bench');
  assert.equal(found?.exercise?.exerciseId, 'bench');
  assert.equal(found?.exercise?.sets?.[0]?.weight, 60);
});



test('Las alternativas configuradas y los tramos sustituidos pasan la validación de copias', () => {
  const backup = { format: 'GymTrackerBackup', formatVersion: 1, data: {
    exercises: [
      { id: 'bench', name: 'Press banca', modality: 'traditional' },
      { id: 'db-bench', name: 'Press banca mancuernas', modality: 'traditional' }
    ],
    plans: [{ id: 'p1', name: 'Fuerza', status: 'active', sessions: [{ id: 's1', name: 'A', exercises: [
      { id: 'cfg1', exerciseId: 'bench', modality: 'traditional', sets: [{ id: 'ps1' }], alternativeExerciseIds: ['db-bench'] }
    ] }] }],
    workouts: [{ id: 'w1', planId: 'p1', sessionId: 's1', status: 'completed', startedAt: '2026-01-01T10:00:00.000Z', exercises: [
      { id: 'we1', exerciseId: 'db-bench', configId: 'cfg1', modality: 'traditional', sets: [{ id: 'ws2' }], plannedExerciseId: 'bench', alternativeOptions: [
        { id: 'bench', name: 'Press banca', modality: 'traditional' }, { id: 'db-bench', name: 'Press banca mancuernas', modality: 'traditional' }
      ], alternativeAttempts: [{ exerciseId: 'bench', modality: 'traditional', sets: [{ id: 'ws1' }] }] }
    ] }],
    measurements: [], settings: []
  } };
  assert.equal(validateBackup(backup), true);
  const invalid = structuredClone(backup);
  invalid.data.workouts[0].exercises[0].alternativeAttempts[0].exerciseId = '<bad>';
  assert.throws(() => validateBackup(invalid), /tramo anterior/i);
});

test('La doble progresión solo se alcanza cuando todas las series completadas llegan al máximo', () => {
  const range = { min: 6, max: 10 };
  assert.equal(isRepRangeAchieved([
    { done: true, reps: 10 }, { done: true, reps: 10 }, { done: true, reps: 10 }
  ], range), true);
  assert.equal(isRepRangeAchieved([
    { done: true, reps: 10 }, { done: true, reps: 9 }, { done: true, reps: 10 }
  ], range), false);
  assert.equal(isRepRangeAchieved([
    { done: true, reps: 10 }, { done: true, reps: 10 }, { done: false, reps: 10 }
  ], range), false);
});

test('La doble progresión rechaza rangos inválidos y admite rangos válidos en copias', () => {
  const backup = { format: 'GymTrackerBackup', formatVersion: 1, data: {
    exercises: [{ id: 'bench', name: 'Press banca', modality: 'traditional' }],
    plans: [{ id: 'p1', name: 'Fuerza', status: 'active', sessions: [{ id: 's1', name: 'A', exercises: [
      { id: 'cfg1', exerciseId: 'bench', modality: 'traditional', sets: [{ id: 'ps1' }], repRange: { min: 6, max: 10 } }
    ] }] }],
    workouts: [{ id: 'w1', planId: 'p1', sessionId: 's1', status: 'completed', startedAt: '2026-01-01T10:00:00.000Z', exercises: [
      { id: 'we1', exerciseId: 'bench', configId: 'cfg1', modality: 'traditional', sets: [{ id: 'ws1', done: true, reps: 10 }], repRange: { min: 6, max: 10 } }
    ] }], measurements: [], settings: []
  } };
  assert.equal(validateBackup(backup), true);
  const invalid = structuredClone(backup);
  invalid.data.plans[0].sessions[0].exercises[0].repRange = { min: 10, max: 6 };
  assert.throws(() => validateBackup(invalid), /rango de repeticiones no válido/i);
});


test('RIR objetivo opcional admite enteros de 0 a 5 y rechaza valores fuera de rango', () => {
  const backup = { format: 'GymTrackerBackup', formatVersion: 1, data: {
    exercises: [{ id: 'bench', name: 'Press banca', modality: 'traditional' }],
    plans: [{ id: 'p1', name: 'Fuerza', status: 'active', sessions: [{ id: 's1', name: 'A', exercises: [
      { id: 'cfg1', exerciseId: 'bench', modality: 'traditional', sets: [{ id: 'ps1' }], rirTarget: 2 }
    ] }] }],
    workouts: [{ id: 'w1', planId: 'p1', sessionId: 's1', status: 'completed', startedAt: '2026-01-01T10:00:00.000Z', exercises: [
      { id: 'we1', exerciseId: 'bench', configId: 'cfg1', modality: 'traditional', sets: [{ id: 'ws1' }], rirTarget: 0 }
    ] }], measurements: [], settings: []
  } };
  assert.equal(validateBackup(backup), true);
  const invalidPlan = structuredClone(backup);
  invalidPlan.data.plans[0].sessions[0].exercises[0].rirTarget = 6;
  assert.throws(() => validateBackup(invalidPlan), /RIR objetivo no válido/i);
  const invalidWorkout = structuredClone(backup);
  invalidWorkout.data.workouts[0].exercises[0].rirTarget = 1.5;
  assert.throws(() => validateBackup(invalidWorkout), /RIR objetivo no válido/i);
  const legacy = structuredClone(backup);
  delete legacy.data.plans[0].sessions[0].exercises[0].rirTarget;
  delete legacy.data.workouts[0].exercises[0].rirTarget;
  assert.equal(validateBackup(legacy), true);
});

process.stdout.write(`\n${passed}/16 pruebas superadas.\n`);
