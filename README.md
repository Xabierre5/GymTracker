# GymTracker V1.0.6

PWA personal para organizar rutinas, registrar sesiones y seguir medidas corporales. No usa cuentas, publicidad, backend, CDN ni bibliotecas externas. Los datos se guardan en IndexedDB del navegador.

## Cambios de la versión 1.0.6

- En la pantalla **Entrenar**, la doble progresión se muestra de forma compacta mediante el rango configurado (por ejemplo, **6–10 reps**). Se ha eliminado el bloque explicativo largo.
- Se han retirado los indicadores **Entrenamientos completados** y **Siguiente sesión propuesta** de la tarjeta del plan para liberar espacio y evitar que nombres de sesión largos descompongan la pantalla. La selección automática de la próxima sesión sigue funcionando como valor predeterminado.
- Las opciones de **Elige sesión** aparecen ahora en una lista vertical, una debajo de otra y ocupando el ancho disponible, también en móvil.
- No se cambia el esquema IndexedDB ni la estructura de datos de los entrenamientos.

PWA personal para organizar rutinas, registrar sesiones y seguir medidas corporales. No usa cuentas, publicidad, backend, CDN ni bibliotecas externas. Los datos se guardan en IndexedDB del navegador.

## Cambios de la versión 1.0.5

- En el planificador se puede definir un RIR objetivo opcional (0–5) para cada ejercicio tradicional. Durante el entrenamiento aparece destacado en la tarjeta de ese ejercicio. Los planes y copias anteriores sin RIR siguen siendo válidos.
- Se han ajustado los contenedores y reglas de salto de línea para que descripciones y nombres largos permanezcan dentro de la pantalla en móvil y escritorio.

## Cambios de la versión 1.0.4

- En ejercicios de modalidad tradicional se puede activar **doble progresión** y configurar un rango de repeticiones, por ejemplo 6–10.
- Durante el entrenamiento se muestra el rango y la regla: mantener el peso hasta completar el máximo en todas las series; en la siguiente sesión, aumentar la carga y volver al mínimo.
- Si la última sesión completada alcanzó el máximo en todas las series dentro del mismo rango, la siguiente sesión precarga las repeticiones mínimas y avisa de que toca aumentar la carga. El peso se deja como referencia para que el usuario introduzca el incremento adecuado.
- Los entrenamientos anteriores y ejercicios sin rango mantienen su funcionamiento. La copia JSON sigue siendo compatible con el formato existente.

### Cómo configurar la doble progresión

1. En **Rutinas**, edita el ejercicio (por ejemplo, Press banca).
2. En la modalidad **Tradicional**, marca **Usar doble progresión**.
3. Introduce el mínimo y el máximo (por ejemplo, 6 y 10) y guarda. El número de series y las cargas por serie se siguen configurando como siempre.
4. Durante el entrenamiento verás el rango junto al número de series y una indicación de cómo progresar. Registra las repeticiones reales de cada serie.
5. Cuando todas las series estén marcadas y hayan alcanzado al menos el máximo, GymTracker mostrará que la próxima vez toca subir la carga. En esa siguiente sesión volverá a precargar el mínimo de repeticiones y conservará la carga anterior como referencia; ajusta manualmente el peso al incremento que corresponda a ese ejercicio.

La aplicación no aumenta el peso automáticamente porque el incremento adecuado depende del ejercicio, del material disponible y de los discos/mancuernas disponibles. El aviso de «subir carga» solo se activa si el rango de la sesión anterior coincide con el que está configurado y se completaron todas las series previstas.

## Cambios de la versión 1.0.3

- En el planificador se pueden asociar alternativas de la misma modalidad a un ejercicio.
- Durante el entrenamiento aparece «Cambiar ejercicio» cuando hay alternativas configuradas. La sustitución conserva el hueco del plan y registra el ejercicio realmente realizado. Si ya hay series introducidas, guarda ese tramo previo por separado en lugar de mezclarlo con el nuevo ejercicio.
- Las series y el volumen de los tramos anteriores siguen contando en el entrenamiento; el historial por ejercicio y la exportación CSV también los tienen en cuenta.

### Cómo configurar alternativas

1. En **Rutinas**, edita el ejercicio para el que quieras preparar un plan B.
2. En **Alternativas**, selecciona ejercicios ya existentes en el catálogo o escribe uno nuevo en «Crear alternativa nueva…» y pulsa **Añadir**. Ese nuevo ejercicio se añade al catálogo y queda seleccionado como alternativa.
3. Guarda el ejercicio. Durante el entrenamiento aparecerá **Cambiar ejercicio**; elige una de las alternativas para sustituirlo en esa sesión.
4. Solo se ofrecen alternativas de la misma modalidad para mantener el mismo tipo de registro (por ejemplo, series/repeticiones/carga). Si ya habías empezado a registrar el ejercicio, GymTracker conserva ese tramo por separado antes de pasar a la alternativa.

## Cambios heredados de la versión 1.0.2

- Durante una sesión se puede **Descartar entrenamiento**; tras confirmarlo, desaparece del historial y no altera la rotación de sesiones.
- Los entrenamientos completados o parciales se pueden borrar desde el historial o desde su detalle, siempre con confirmación.
- En las series solo se registran repeticiones/segundos, carga y si se han completado. Se mantiene un único comentario final por ejercicio; se eliminan de la interfaz los comentarios generales y los de cada serie.
- El tiempo total del entrenamiento se actualiza en pantalla cada segundo, sin depender de que haya un temporizador de descanso o de protocolo activo.
- Se conserva el mismo esquema IndexedDB. La actualización no borra planes, ejercicios, entrenamientos ni medidas ya guardados.

## Contenido

- `index.html`, `styles.css`, `app.js`, `db.js`, `utils.js`: aplicación.
- `manifest.webmanifest`: instalación PWA.
- `sw.js`: caché offline y actualización de recursos.
- `assets/`: iconos SVG.
- `tests/`: pruebas automáticas ejecutables en navegador.

## Publicar en GitHub Pages

1. Descomprime `GymTracker_V1.0.6.zip`.
2. Crea un repositorio en GitHub (puede ser privado o público según tu plan y configuración de Pages).
3. Sube **el contenido de esta carpeta**, no la carpeta contenedora adicional: `index.html`, `app.js`, `db.js`, `utils.js`, `styles.css`, `manifest.webmanifest`, `sw.js`, `assets/` y `tests/`.
4. En el repositorio, abre **Settings → Pages**.
5. En **Build and deployment**, elige **Deploy from a branch**, selecciona `main` y `/ (root)` (o la carpeta donde hayas subido los archivos) y guarda.
6. Espera a que GitHub Pages publique la web y abre la URL HTTPS que muestra esa pantalla. En un repositorio de proyecto, normalmente la dirección termina en `/<nombre-del-repositorio>/`.

La aplicación usa rutas relativas (`./`), por lo que está preparada para publicarse en un subdirectorio como GitHub Pages.

## Instalar en Android

1. Abre la URL HTTPS de GitHub Pages en **Google Chrome para Android**.
2. Espera a que cargue una vez con conexión para que el Service Worker almacene los recursos.
3. Abre el menú de Chrome (⋮) y elige **Instalar aplicación** o **Añadir a pantalla de inicio**. El texto exacto depende de la versión de Chrome.
4. Abre GymTracker desde el icono instalado.
5. Para comprobar offline, abre la app una vez conectada, cierra Chrome o activa el modo avión y vuelve a abrir GymTracker. La shell de la aplicación debe cargar y los datos guardados deben seguir disponibles.

La instalación no crea una cuenta ni sincroniza datos entre dispositivos. Los datos pertenecen al almacenamiento del navegador de ese dispositivo y de esa URL/origen.

## Actualizar sin perder históricos

1. Antes de actualizar, exporta una copia JSON desde el menú de GymTracker.
2. Sustituye en GitHub los archivos de la versión anterior por los de la nueva versión, conservando el mismo repositorio y la misma URL.
3. Incrementa `CACHE_NAME` en `sw.js` para cada nueva versión publicada.
4. Abre la app con conexión. Cuando detecte el nuevo Service Worker, pulsa **Actualizar** en el aviso de la aplicación o cierra y vuelve a abrir.
5. IndexedDB es independiente de la caché del Service Worker. La actualización de recursos no borra deliberadamente los planes ni entrenamientos.

No cambies el nombre/origen del repositorio ni borres los datos del sitio en Chrome durante una actualización normal. La versión 1.0.6 mantiene la versión 1 del esquema IndexedDB; las versiones futuras deben incorporar migraciones explícitas en `db.js` en lugar de borrar la base de datos.

## Copias de seguridad

- Entra en el menú superior → **Exportar copia completa (JSON)**. Guarda el archivo fuera del móvil, por ejemplo en Drive o en un ordenador.
- Para restaurar, abre el menú → **Importar copia de seguridad (JSON)** y selecciona el archivo. La aplicación valida formato y estructura y pide confirmación antes de sustituir todos los datos locales.
- Los CSV permiten exportar por separado entrenamientos, series, peso y medidas para abrirlos en Excel.
- Haz copias con regularidad y antes de actualizar, cambiar de navegador, limpiar datos o cambiar de dispositivo.

## Pruebas incluidas

- Las pruebas de lógica se ejecutan con `npm test` en un entorno con Node.js. Cubren fórmulas US Navy, volumen, media móvil, validación de copias JSON y protección básica de CSV.
- `tests/indexeddb-smoke.html` permite comprobar en un navegador real la apertura de IndexedDB, lectura/escritura y borrado de registros temporales. Debe servirse desde el mismo origen de la aplicación (por ejemplo, `https://tuusuario.github.io/tu-repositorio/tests/indexeddb-smoke.html`). Solo crea y elimina registros identificados como prueba.

## Funcionamiento y límites conocidos

- La aplicación funciona sin conexión después de la primera carga online y la instalación de la caché del Service Worker.
- Las alarmas de temporizador se procesan con la aplicación abierta. No se garantizan avisos fiables si Android suspende o cierra el navegador en segundo plano.
- La vibración y el sonido dependen del navegador, permisos, modo de ahorro y restricciones de Android.
- El almacenamiento es local y no se sincroniza. Aunque se solicita almacenamiento persistente desde Ajustes, el navegador/usuario conserva el control del almacenamiento; las copias externas son imprescindibles.
- Los grupos de superserie/circuito permiten asignar nombre, rondas y descanso entre rondas, y se conservan en la configuración; en V1.0.3 no hay un director automático de rondas que alterne ejercicios ni contabilice cada vuelta como una unidad independiente.
- El cálculo US Navy necesita medidas consistentes en centímetros: variante masculina (abdomen a nivel del ombligo, cuello y altura) o femenina (cintura, cadera, cuello y altura). Es una estimación antropométrica, no una medición directa.
- Los gráficos son representaciones de los datos que hayas introducido; no se generan mediciones ni entrenamientos ficticios.
