export const APP_VERSION = '1.0.5';
export const BACKUP_FORMAT_VERSION = 1;

export const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12)}`);
export const nowISO = () => new Date().toISOString();
export const todayISO = () => {
  const date = new Date();
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
};
export const clamp = (n, min, max) => Math.min(max, Math.max(min, n));
export const num = (value) => {
  if (value === '' || value === null || value === undefined) return null;
  const parsed = Number(String(value).replace(',', '.'));
  return Number.isFinite(parsed) ? parsed : null;
};
export const round = (value, decimals = 1) => Number(value.toFixed(decimals));
export const fmt = (value, decimals = 1) => value === null || value === undefined || !Number.isFinite(Number(value)) ? '—' : Number(value).toLocaleString('es-ES', { maximumFractionDigits: decimals });
export const fmtDate = (value, options = {}) => value ? new Date(value).toLocaleDateString('es-ES', { day: '2-digit', month: 'short', year: 'numeric', ...options }) : '—';
export const fmtDateTime = (value) => value ? new Date(value).toLocaleString('es-ES', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit' }) : '—';
export const fmtDuration = (seconds) => {
  const total = Math.max(0, Math.floor(seconds || 0));
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
};
export const escapeHTML = (value = '') => String(value).replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]);
export const log10 = (value) => Math.log(value) / Math.LN10;

export function navyBodyFat({ sex = 'male', heightCm, waistCm, neckCm, hipCm = null }) {
  const height = num(heightCm);
  const waist = num(waistCm);
  const neck = num(neckCm);
  const hip = num(hipCm);
  if (!(height > 0 && waist > 0 && neck > 0)) throw new Error('Introduce altura, cintura/abdomen y cuello con valores válidos.');
  let bodyFat;
  if (sex === 'female') {
    if (!(hip > 0)) throw new Error('Para la fórmula femenina también necesitas introducir la cadera.');
    if (waist + hip <= neck) throw new Error('Las circunferencias no forman una combinación válida para la fórmula.');
    const inches = (cm) => cm / 2.54;
    bodyFat = 163.205 * log10(inches(waist + hip - neck)) - 97.684 * log10(inches(height)) - 78.387;
  } else {
    if (waist <= neck) throw new Error('La medida de abdomen debe ser mayor que la del cuello.');
    const inches = (cm) => cm / 2.54;
    bodyFat = 86.010 * log10(inches(waist - neck)) - 70.041 * log10(inches(height)) + 36.76;
  }
  if (!Number.isFinite(bodyFat) || bodyFat < 0 || bodyFat > 75) throw new Error('El resultado queda fuera de un rango plausible. Revisa las medidas y las unidades (cm).');
  return round(bodyFat, 1);
}

export function workoutVolume(workout) {
  return (workout.exercises || []).reduce((total, exercise) => {
    const segments = [...(exercise.alternativeAttempts || []), exercise];
    return total + segments.reduce((segmentTotal, segment) => {
      if (segment.modality !== 'traditional') return segmentTotal;
      return segmentTotal + (segment.sets || []).reduce((sum, set) => {
        if (!set.done) return sum;
        const reps = num(set.reps);
        const weight = num(set.weight);
        return sum + (reps !== null && weight !== null ? reps * weight : 0);
      }, 0);
    }, 0);
  }, 0);
}

export function countWorkoutSets(workout) {
  return (workout.exercises || []).reduce((sum, exercise) => {
    const segments = [...(exercise.alternativeAttempts || []), exercise];
    return sum + segments.reduce((segmentSum, segment) => segmentSum + (segment.sets || []).filter(set => set.done).length, 0);
  }, 0);
}

export function isRepRangeAchieved(sets, range) {
  const min = num(range?.min);
  const max = num(range?.max);
  if (!Array.isArray(sets) || sets.length === 0 || !Number.isInteger(min) || !Number.isInteger(max) || min < 1 || max <= min) return false;
  return sets.every(set => set?.done === true && Number.isInteger(num(set.reps)) && num(set.reps) >= max);
}

export function averageMoving(values, windowDays = 7) {
  return values.map((entry, index) => {
    const end = entry.date ? new Date(entry.date).getTime() : index;
    const start = entry.date ? end - (windowDays - 1) * 86400000 : Math.max(0, index - windowDays + 1);
    const slice = values.filter((item, itemIndex) => {
      const point = item.date ? new Date(item.date).getTime() : itemIndex;
      return point >= start && point <= end;
    });
    const average = slice.length >= 2 ? round(slice.reduce((sum, item) => sum + Number(item.value), 0) / slice.length, 2) : null;
    return { ...entry, average };
  });
}

export function validateBackup(backup) {
  if (!backup || typeof backup !== 'object' || backup.format !== 'GymTrackerBackup') throw new Error('El archivo no parece una copia de seguridad de GymTracker.');
  if (backup.formatVersion !== BACKUP_FORMAT_VERSION) throw new Error(`Versión de copia no compatible (formato ${backup.formatVersion ?? 'desconocido'}).`);
  if (!backup.data || typeof backup.data !== 'object') throw new Error('La copia no contiene datos.');
  const requiredStores = ['exercises', 'plans', 'workouts', 'measurements', 'settings'];
  for (const store of requiredStores) {
    if (!Array.isArray(backup.data[store])) throw new Error(`La copia está incompleta: falta el bloque ${store}.`);
    const keyField = store === 'settings' ? 'key' : 'id';
    for (const row of backup.data[store]) {
      if (!row || typeof row !== 'object' || Array.isArray(row) || !(keyField in row)) throw new Error(`Hay un registro inválido en ${store}.`);
      if (typeof row[keyField] !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(row[keyField])) throw new Error(`Hay un identificador no válido en ${store}.`);
    }
  }
  const allowedModalities = ['traditional', 'emom', 'amrap', 'isometric', 'timed', 'cardio'];
  const safeId = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/.test(value);
  const validateArray = (value, label) => { if (!Array.isArray(value)) throw new Error(`Estructura no válida: ${label}.`); };
  const validRirTarget = value => value === undefined || value === null || value === '' || (Number.isInteger(num(value)) && num(value) >= 0 && num(value) <= 5);
  const validRepRange = range => {
    if (range === undefined || range === null) return true;
    const min = num(range.min), max = num(range.max);
    return Number.isInteger(min) && Number.isInteger(max) && min >= 1 && max > min && max <= 100;
  };
  for (const exercise of backup.data.exercises) {
    if (typeof exercise.name !== 'string' || !exercise.name.trim() || !allowedModalities.includes(exercise.modality)) throw new Error('Hay un ejercicio del catálogo con datos no válidos.');
  }
  for (const plan of backup.data.plans) {
    if (typeof plan.name !== 'string' || !plan.name.trim() || !['active', 'saved', 'archived'].includes(plan.status)) throw new Error('Hay un plan con datos no válidos.');
    validateArray(plan.sessions, `sesiones del plan ${plan.id}`);
    for (const session of plan.sessions) {
      if (!session || !safeId(session.id) || typeof session.name !== 'string') throw new Error('Hay una sesión con datos no válidos.');
      validateArray(session.exercises, `ejercicios de la sesión ${session.id}`);
      for (const config of session.exercises) {
        if (!config || !safeId(config.id) || !safeId(config.exerciseId) || !allowedModalities.includes(config.modality)) throw new Error('Hay una configuración de ejercicio no válida.');
        validateArray(config.sets, `series de la configuración ${config.id}`);
        if (config.sets.some(set => !set || !safeId(set.id))) throw new Error('Hay una serie de rutina con identificador no válido.');
        if (config.alternativeExerciseIds !== undefined && (!Array.isArray(config.alternativeExerciseIds) || config.alternativeExerciseIds.some(id => !safeId(id) || id === config.exerciseId))) throw new Error('Hay una alternativa de ejercicio con identificador no válido.');
        if (config.repRange !== undefined && !validRepRange(config.repRange)) throw new Error('Hay un rango de repeticiones no válido en el plan.');
        if (!validRirTarget(config.rirTarget)) throw new Error('Hay un RIR objetivo no válido en el plan (usa un entero de 0 a 5).');
      }
    }
  }
  for (const workout of backup.data.workouts) {
    if (!['inProgress', 'completed', 'partial'].includes(workout.status) || typeof workout.startedAt !== 'string' || !safeId(workout.planId) || !safeId(workout.sessionId)) throw new Error('Hay un entrenamiento con datos no válidos.');
    validateArray(workout.exercises, `ejercicios del entrenamiento ${workout.id}`);
    for (const exercise of workout.exercises) {
      if (!exercise || !safeId(exercise.id) || !safeId(exercise.exerciseId) || !safeId(exercise.configId) || !allowedModalities.includes(exercise.modality)) throw new Error('Hay un registro de ejercicio no válido.');
      validateArray(exercise.sets, `series del ejercicio ${exercise.id}`);
      if (exercise.sets.some(set => !set || !safeId(set.id))) throw new Error('Hay una serie histórica con identificador no válido.');
      if (exercise.plannedExerciseId !== undefined && !safeId(exercise.plannedExerciseId)) throw new Error('El ejercicio previsto tiene un identificador no válido.');
      if (exercise.repRange !== undefined && !validRepRange(exercise.repRange)) throw new Error('Hay un rango de repeticiones no válido en el entrenamiento.');
      if (!validRirTarget(exercise.rirTarget)) throw new Error('Hay un RIR objetivo no válido en el entrenamiento (usa un entero de 0 a 5).');
      if (exercise.alternativeOptions !== undefined && (!Array.isArray(exercise.alternativeOptions) || exercise.alternativeOptions.some(option => !option || !safeId(option.id) || typeof option.name !== 'string' || !allowedModalities.includes(option.modality)))) throw new Error('Hay una opción alternativa no válida en el entrenamiento.');
      if (exercise.alternativeAttempts !== undefined) {
        validateArray(exercise.alternativeAttempts, `tramos anteriores del ejercicio ${exercise.id}`);
        for (const attempt of exercise.alternativeAttempts) {
          if (!attempt || !safeId(attempt.exerciseId) || !allowedModalities.includes(attempt.modality)) throw new Error('Hay un tramo anterior de ejercicio no válido.');
          if (attempt.repRange !== undefined && !validRepRange(attempt.repRange)) throw new Error('Hay un rango de repeticiones no válido en un tramo anterior.');
          validateArray(attempt.sets, `series del tramo anterior ${attempt.exerciseId}`);
          if (attempt.sets.some(set => !set || !safeId(set.id))) throw new Error('Hay una serie de un tramo anterior con identificador no válido.');
        }
      }
    }
  }
  for (const measurement of backup.data.measurements) {
    if (typeof measurement.date !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(measurement.date)) throw new Error('Hay una medición con fecha no válida.');
  }
  for (const setting of backup.data.settings) {
    if (typeof setting.key !== 'string' || !/^[A-Za-z0-9_-]{1,128}$/.test(setting.key)) throw new Error('Hay un ajuste con identificador no válido.');
  }
  return true;
}

export function csvCell(value) {
  let text = value === null || value === undefined ? '' : String(value);
  if (/^[=+@\-]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

export function toCSV(rows, columns, delimiter = ';') {
  const header = columns.map(column => csvCell(column.label)).join(delimiter);
  const body = rows.map(row => columns.map(column => csvCell(typeof column.value === 'function' ? column.value(row) : row[column.value])).join(delimiter));
  return `\uFEFF${[header, ...body].join('\r\n')}`;
}

export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.append(link);
  link.click();
  link.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function exerciseLabel(exercise) {
  return exercise?.snapshot?.name || exercise?.name || 'Ejercicio';
}

export function lastCompletedExercise(workouts, exerciseId, beforeDate = null) {
  const eligible = workouts
    .filter(workout => workout.status === 'completed' && (!beforeDate || workout.startedAt < beforeDate))
    .sort((a, b) => new Date(b.startedAt) - new Date(a.startedAt));
  for (const workout of eligible) {
    for (const item of (workout.exercises || [])) {
      const segments = [...(item.alternativeAttempts || []), item].reverse();
      const match = segments.find(segment => segment.exerciseId === exerciseId);
      if (match) return { workout, exercise: match };
    }
  }
  return null;
}
