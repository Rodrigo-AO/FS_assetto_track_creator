# Assetto Track Creator

Diseña circuitos de conos tipo Formula Student sobre el mapa satélite y expórtalos como pista jugable de **Assetto Corsa**.

## Arranque

```bash
npm install
npm run dev
```

Abre http://localhost:5173. Para instalar las pistas directamente en el juego, la app busca Assetto Corsa en las bibliotecas de Steam; si está en otro sitio, arráncala con `ATC_AC_PATH=<carpeta de assettocorsa>`.

## Uso rápido

1. **Crear circuito** → *Delimitar área* (polígono o rectángulo). Fuera del área el mapa se oscurece y se activan el resto de herramientas.
2. **Track creator**: traza la pista por puntos, con la pluma Bézier o a mano alzada. Ancho de 3 m por defecto (simétrico o por lado, arrastrando los bordes discontinuos) y conos automáticos cada 5 m: azules a la izquierda y amarillos a la derecha.
   **Track presets**: circuitos ya hechos (trazado, conos y salida). *Skidpad* (D4.1) y *Acceleration* (D5.1) según FS Rules 2026, que se colocan con un clic y se giran desde el panel, y tres AutoX que se cargan en su sitio real: *Jerez Parking*, *Jerez Neumáticos* e *Isla Mágica Pruebas de Piloto* (o se colocan donde quieras). Sustituyen el trazado, los conos y las líneas actuales; se puede deshacer y editar después.
   **Importar circuito .mat** (en Track presets): crea la pista desde un circuito del simulador de tiempo por vuelta (ver [Circuitos desde un .mat](#circuitos-desde-un-mat-simulador-de-tiempo-por-vuelta)).
3. **Salida / Meta** (obligatoria) y **Sectores**: clic sobre la pista.
4. **Conos** manuales (azul, amarillo, naranja, naranja grande) y **Tipo de suelo** (asfalto, césped o grava). Con la herramienta Conos, clic derecho quita un cono, también uno automático: se guarda su posición y no vuelve a generarse (*Restaurar* los devuelve todos; vuelven solos si cambia la separación entre conos o el trazado los mueve más de 0,5 m). La opción *Hitbox* de la herramienta Conos afecta a todos los conos:
   - **Activada:** los conos son objetos físicos de AC que el coche derriba y arrastra, con la masa de un cono real (**0,45 kg**). **Requiere Custom Shaders Patch con la física extendida:** la pista exportada la activa en `data/surfaces.ini` (`WAV_PITCH=extended-0` en `[SURFACE_0]` y una sección `[DYNAMIC_OBJECTS_ATC_CONES]` con la masa). Sin CSP, AC no puede abrir una pista con conos derribables.
   - **Desactivada:** los conos se atraviesan y cada cono tocado suma **2 s** a la vuelta. Un script de pista de Custom Shaders Patch avisa al tocarlo y, al cerrar la vuelta, muestra el tiempo con la penalización. AC no deja cambiar el tiempo oficial de la vuelta, así que la penalización solo aparece en ese aviso. Sin CSP no hay penalización.
5. **Brush**: arrastra para esparcir **arena** o **grava**, con el tamaño que elijas. Funciona como el pincel de máscaras de Lightroom: lo pintado aparece mientras arrastras y repasar (también sin soltar) ensucia más. El pincel se difumina desde el centro, que deja el 75 % de una pasada completa. En AC reduce el agarre en tres niveles según lo cargada que esté la zona y ensucia los neumáticos. En modo *Borrar* quita las pasadas que toque el pincel.
6. **Desnivelador** (*Positivo* / *Negativo*): sube o baja el suelo por donde arrastras, igual que el Brush. Una pasada deja ±7,5 cm en el centro y el desnivel queda entre −1 m y 5 m. En el mapa libre y en los escenarios 3D (Isla Mágica, ETSI) se deforma el propio suelo, conservando su textura. Sobre los circuitos de AC solo se puede subir: se añade un parche sobre su suelo, porque sus kn5 no se modifican.
7. **Vista topográfica** (botón en los ajustes del Desnivelador): cambia el satélite por el desnivel a color, con escala fija: verde el suelo original, azul −1 m y rojo 5 m. Solo se ve con el Desnivelador activo.
8. **Muros de neumáticos**: haz clic para trazar un muro de neumáticos apilados (doble clic o Enter para terminar), o pulsa *Rodear la pista con neumáticos* para poner uno a cada lado a la distancia que elijas. Se elige cuántos neumáticos por pila (1–5) y la pintura (negro, rojo y blanco, blanco). Clic en un muro para cambiarlo, moverle los puntos o borrarlo (Supr).
9. **Árboles**: pincel que planta árboles (frondosos, coníferas o mezcla) a la altura y densidad elegidas, o los tala en modo *Talar*. *Plantar junto al borde del área* llena una franja junto al límite. Nunca se plantan sobre la pista ni a menos de la distancia mínima, ni encima de muros o conos.
10. **Zonas de paso** (solo con una ubicación 3D: escenario o circuito de AC): dibuja un polígono donde tu pista tenga que cruzar un muro, una valla o neumáticos del modelo original, y al exportar se quitan. Clic derecho en una zona para quitarla. Ver [Zonas de paso](#zonas-de-paso).
11. **Exportar** → *Instalar en Assetto Corsa* o *Descargar ZIP*. Con trazado, la pista lleva además:
   - **Línea de IA** (`ai/fast_lane.ai`) generada desde el eje: un punto cada 1,5 m, empezando en la salida/meta. Con ella funcionan el delta de AC (la app *Performance Delta* compara cada vuelta con la mejor punto a punto, y así se ve dónde se gana y se pierde tiempo), el orden en carrera y la IA.
   - **Cámaras TV** para la repetición: dos juegos, *TV 1* (a pie de pista) y *TV 2* (elevadas), en el exterior de las curvas. Se activan con F3.

### Circuitos desde un .mat (simulador de tiempo por vuelta)

*Track presets → Importar circuito .mat…* lee los circuitos del simulador de tiempo por vuelta (`DIN-LaptimeSimulator/Circuitos`, los que carga `Script_Circuito.m`) y los convierte en un Track preset más, que se coloca con un clic y se gira desde el panel. Si aún no hay área, se crea una rectangular alrededor del circuito; si hay una que se puede editar y no cabe, ofrece sustituirla.

- **Formato:** MAT de MATLAB versión 5 (el de `save`, comprimido o no). Lee los vectores `x`, `y` (eje en metros) y, si están, `w_left` / `w_right` (semianchos en metros); también dentro de una estructura (`circuito.x`…). Los `-v7.3` (HDF5) no se leen: guárdalos con `save(..., '-v7')`. `curv` no se usa (la curvatura sale del propio eje) y `z` / `road_slope` no se importan: la pista queda plana y se avisa.
- **Precisión:** el eje pasa por todos los puntos del archivo (spline cúbica sobre la longitud de arco por cuerdas, la misma parametrización que el simulador) y se ajusta con nodos Bézier hasta **1 cm**, igual que los anchos (pchip, que no se pasa de los datos). El panel muestra la desviación máxima medida punto a punto contra el eje que se exporta, el número de nodos y el radio mínimo. La *Precisión del ajuste* (1 / 5 / 10 cm) cambia exactitud por menos nodos para editar a mano.
- **Cerrado o abierto:** si el último punto está a menos de 1 m del primero, es un circuito cerrado con la salida/meta en el primer punto. Si no (AutoX con salida y meta separadas), se añaden 30 m de recta de entrada para la parrilla y 30 m de frenada tras la meta, con conos naranjas; la salida es la línea de vuelta de AC y la meta su primer sector, como en *Acceleration*.
- **Conos:** los automáticos de la app (azules a la izquierda, amarillos a la derecha, cada 5 m por defecto) y dos naranjas grandes en cada extremo de las líneas. Sin anchos en el archivo se usa el *Ancho total* del panel (3 m por defecto).
- **Avisos:** cruces o tramos que se tocan (sus conos se mezclarían; p. ej. `Skidpad.mat`, mejor el Track preset *Skidpad*), rectas añadidas que pasan cerca del trazado, anchos fuera de 0,5–15 m y desviaciones de más del doble de la tolerancia (p. ej. un cierre con salto en los datos).
- Código: `src/domain/matTrack/` (lector MAT, interpolación, ajuste Bézier y conversión, con tests); los tests usan también `mat-tracks/*.mat` si están.

### Muros de neumáticos y árboles

Decoran la pista para que no parezca plana. Se generan como mallas propias, sin modelos externos, agrupadas por casillas de 50 m (como los conos) y con sombra.

- **Neumáticos:** de turismo (Ø 62 cm, 21 cm de alto), tumbados y apilados, cada pila tocando a la siguiente. En AC son sólidos: un colisionador invisible (`1WALL_SCENERY`, como el muro del perímetro) en la cara del muro, a ±31 cm de su línea.
- **Rodear la pista:** pone el muro con la cara a la distancia pedida del borde de la pista, a cada lado, y lo quita donde no cabe (interior de horquillas, rectas muy juntas) o sale del área. Volver a generarlo sustituye solo los muros automáticos; los dibujados a mano se conservan. Si se cambia el trazado hay que volver a generarlos.
- **Árboles:** frondosos (copa de varias manchas) y coníferas (cuatro pisos), con altura ±25 % de la elegida. La forma de cada uno sale de su id, así que es la misma en cada exportación. El tronco tiene colisión hasta 3 m.
- **Peso:** unos 130 vértices por pila de tres neumáticos y 100–200 por árbol. Rodear el AutoX FSMost (1,7 km de muro, 2 900 pilas) deja un kn5 de unos 27 MB. Más de 2 500 árboles avisa al exportar.
- **Avisos al exportar:** muros que pisan la pista y árboles que han quedado sobre ella tras mover el trazado.
- Código: `src/domain/scenery/` (colocación, con tests) y `src/export/ac/sceneryMeshes.ts` (mallas).

### Zonas de paso

Los escenarios 3D y los circuitos de AC traen sus propias barreras (muros de hormigón, vallas, neumáticos, gradas). Una zona de paso las quita dentro de un polígono para que la pista pueda pasar por ahí. Funciona con cualquier kn5, sin saber nada del circuito concreto:

- **Qué se quita:** las mallas de colisión `WALL` de AC, y de las visibles, todo lo que sobresale más de 25 cm del suelo físico (muros, vallas, neumáticos, carteles, gradas, árboles) y las caras hacia abajo que lo acompañan. El suelo, los pianos, las líneas pintadas y la hierba baja se quedan.
- **Cómo se corta:** los objetos pequeños (hasta 12 m de diagonal: un neumático, un bloque, un árbol) con el centro dentro se quitan enteros. Lo demás se corta justo en el borde de la zona, interpolando UV y normales, así que la barrera queda intacta fuera.
- **Escenarios 3D:** el kn5 del escenario se exporta ya recortado (también en el ZIP).
- **Circuitos de AC:** el circuito instalado no se toca. Al *Instalar en Assetto Corsa*, el servidor local copia los kn5 afectados ya recortados en la carpeta de la pista (`atc_cut_<archivo>.kn5`) y el `models.ini` los carga en lugar de los originales. Pueden ser copias grandes: si la zona toca el kn5 principal de Hockenheim son 149 MB. Con *Descargar ZIP* las zonas no se aplican (el diálogo lo avisa).
- Código: `src/export/ac/kn5Cut.ts` (recorte sobre los bytes del kn5, con tests) y `server/acPassages.ts`.

**Editar circuito** (menú principal): elige el .zip de un circuito exportado (el de *Descargar ZIP*, o la carpeta de la pista comprimida) y se abre de nuevo en el editor. La exportación guarda el proyecto en `atc/project.json`, con la firma de la app y la versión del formato. Un .zip que no sea un circuito de Assetto Track Creator da un error.

## Presets con escenario 3D

El desplegable **Presets**, junto a «Menú», ofrece cuatro escenarios modelados en Blender a partir de imágenes de Google Maps, Street View y la ortofoto PNOA: **Parking Isla Mágica** (parking de asfalto con farolas, caseta de seguridad y muros de chapa), **Pistas ETSI** (pista verde hundida que pasa bajo un puente y desemboca en un segundo círculo verde), **Parking Jerez** (aparcamiento del Circuito de Jerez con el trazado pintado) y **Karting Jerez** (Jerez Neumáticos, con sus muros de neumáticos). Los dos de Jerez llevan la pendiente media real (MDT05 del IGN). Al elegir una, el área queda fijada y, al exportar, la pista incluye el escenario 3D (`models.ini` con dos modelos), con conos, líneas y coches apoyados en el terreno.

- Modelos editables: `presets/<id>/<id>.blend` (Git LFS).
- Escenarios exportados: `public/presets/<id>/` (kn5, `terrain.json`, `manifest.json`, `preview.jpg`).
- Pipeline (escena medida en `tools/presets/scenes/<id>.py` → `.blend` → kn5): `tools/presets/`. Con `-ExportOnly` se reexporta un `.blend` retocado a mano.

```bash
powershell -File tools/presets/build_preset.ps1 etsi
```

Referencias visuales: Google Maps y Street View (solo para medir) y PNOA máxima actualidad (CC-BY 4.0 scne.es). Texturas CC0 de [Poly Haven](https://polyhaven.com).

### Track presets de AutoX

Los datos están en `src/domain/trackPresets/autocross.json`. *Isla Mágica Pruebas de Piloto* la genera `digitize.py` a partir de su dibujo, georreferenciado (`georef.json`). *Jerez Parking* y *Jerez Neumáticos* partieron también de los dibujos, pero se retocaron a mano en la app para acercarlos a la realidad y se importan desde el .zip exportado con `import_zip.py`:

```bash
tools/presets/.venv/Scripts/python.exe tools/track_presets/digitize.py
tools/presets/.venv/Scripts/python.exe tools/track_presets/import_zip.py jerez_parking ruta/atc_jerez_parking.zip
```

### Circuitos de Assetto Corsa

El mismo desplegable ofrece circuitos ya instalados en AC: **Circuit de Barcelona-Catalunya** y **Hockenheimring**. Sobre ellos el área se delimita libremente y la app solo genera los conos, las líneas y los puntos de salida; el suelo es el del circuito (no se genera asfalto ni zonas de «Tipo de suelo»). La pista exportada carga los kn5 del circuito instalado con rutas `../<circuito>/…`, sin copiarlos.

Dependencias (deben estar en `assettocorsa/content/tracks`):

| Preset | Carpeta | Origen |
|---|---|---|
| Circuit de Barcelona-Catalunya | `ks_barcelona` (trazado `layout_gp`) | Kunos, incluido en Assetto Corsa |
| Hockenheimring | `t78_hockenheimring` (trazado `gp`) | Mod [Hockenheimring Multi Layout](https://www.overtake.gg/downloads/hockenheimring-multi-layout.7223/) de Tommy78 |

Para instalar Hockenheim, descarga el mod y descomprímelo en `assettocorsa/content/tracks`. Crea la carpeta `t78_hockenheimring`.

- El servidor local (`npm run dev`) lee los kn5 del circuito para saber qué modelos cargar y la altura de su suelo bajo el área. Nada derivado del circuito se guarda en el repositorio.
- **Capa «Superficies de AC»** (leyenda abajo a la izquierda): pinta sobre el satélite las superficies físicas del circuito de AC (asfalto de pista, pianos, pit lane, escapatorias asfaltadas, césped y grava). El satélite y el modelo de AC difieren varios metros en algunas zonas, así que construye sobre esta capa, no sobre el asfalto de la foto.
- **Validación en vivo**: la leyenda indica qué porcentaje del trazado cae sobre pavimento de AC y cuántos conos quedan en césped, grava o sin suelo. En el mapa, esos tramos se marcan en rojo y esos conos con borde rojo, y el diálogo de exportación lo repite como aviso. Donde el circuito no tiene suelo físico (p. ej. el paddock de Barcelona) no se puede circular en AC.
- La georreferencia (circuito de AC ↔ mapa) está en `src/domain/presets/sites.json`. Se calcula ajustando la línea de IA del circuito al trazado de OpenStreetMap (© colaboradores de OpenStreetMap, ODbL):

```bash
tools/presets/.venv/Scripts/python.exe tools/presets/georef_circuit.py montmelo
```

## Desarrollo

| Comando | |
|---|---|
| `npm test` | Tests (Vitest) |
| `npm run typecheck` | TypeScript estricto |
| `npm run build` | Build de producción |
| `npx vite-node scripts/export-sample.ts <carpeta>` | Exporta un circuito de ejemplo |

La documentación completa (arquitectura, formato de pista de AC, decisiones y backlog) está en Obsidian: `04 - Memoria Claude/assetto_track_creator`.
