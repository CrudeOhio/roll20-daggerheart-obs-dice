# 🎲 Daggerheart 3D Dice Overlay para OBS (Roll20 & Demiplane)

Sistema 100% local y portátil (sin Node.js, Python ni ejecutables `.exe`) que captura en tiempo real las tiradas de **Daggerheart** en **Roll20** (ficha de Demiplane Nexus) y las muestra con dados 3D y tarjetas de resultado sobre fondo transparente en **OBS Studio**.

> 💡 Proyecto desarrollado con **Vibe Coding**.

---

## 🌟 Características

- **Cero dependencias externas**: El puente HTTP local corre directamente dentro de **OBS Studio** mediante su motor nativo **LuaJIT** (`roll20-daggerheart-obs.lua` sobre Winsock2 `127.0.0.1:19455`, con buffer circular `rolls[]` de 20 tiradas y límite de petición de 64 KB).
- **Tres fuentes independientes y sincronizadas en OBS**:
  - `Daggerheart - Dados 3D` (`mode=dice`): Dados poliédricos con físicas reales, tamaño constante en píxeles configurable y d4 tipo Cristal.
  - `Daggerheart - Tarjeta Persistente` (`mode=card&persist=1`): Muestra siempre la última tirada recibida (incluyendo al recargar OBS) y permanece visible hasta la siguiente tirada.
  - `Daggerheart - Tarjeta Temporal` (`mode=card&persist=0`): Aparece tras el retardo configurado y se oculta automáticamente al finalizar su duración.
- **Cola animada en serie y encaje adaptable**: Las tiradas rápidas entran en cola (`MAX_CARD_QUEUE = 20`) ejecutándose estrictamente en serie con animación suave entre cambios, deduplicación por ID y escalado fluido al tamaño de la fuente en OBS.
- **Soporte completo de tiradas Daggerheart**:
  - **Dualidad (`2d12`)**: *Trait Roll*, *Attack Roll*, *Spellcast Roll*, *Reaction Roll* con pestaña fiel de **WITH HOPE**, **WITH FEAR** y **CRITICAL SUCCESS**, indicador **(REROLL)** y dados extra de **Ventaja** y **Desventaja**.
  - **Estándar**: *Damage Roll*, *Rally Die*, *Feature Roll*, *Custom Roll* y cualquier dado poliédrico (`d4`, `d6`, `d8`, `d10`, `d12`, `d20`).
- **Widget integrado en Roll20**: Barra minimalista arrastrable con comprobación inicial `/health`, indicador LED de conexión, botón de reenvío y adaptación automática a tema Light/Dark.
- **Actualización automática del Userscript**: Instalable en 1 clic desde GitHub con `@updateURL` y `@downloadURL`.

---

## 📁 Estructura del Proyecto

```text
roll20-daggerheart-obs-dice/
├── roll20-daggerheart-obs.lua                    # Script Lua para OBS (servidor HTTP local + gestión de fuentes por secciones)
├── overlay/
│   ├── index.html                                # Vista 3D y tarjeta transparente para OBS
│   ├── styles.css                                # Estilos fluidos, animación de cambio y temas
│   ├── roll-card.js                              # Componente reutilizable de tarjeta, cola en serie y transiciones
│   └── app.js                                    # Motor 3D (Three.js + Cannon.js), audio y polling a OBS
├── userscript/
│   └── roll20-daggerheart-interceptor.user.js    # Userscript para Roll20 (v1.1.1, widget Light/Dark arrastrable)
└── README.md                                     # Guía de uso
```

---

## 🚀 Instalación en 4 pasos

### 1. Descargar el proyecto
- **Opción A — Download ZIP (más fácil):**
  1. En GitHub, pulsa el botón verde **`<> Code`** → **`Download ZIP`**.
  2. Descomprime el archivo en una carpeta fija de tu equipo (por ejemplo `Documentos\roll20-daggerheart-obs-dice`).
- **Opción B — Git Clone:**
  ```bash
  git clone https://github.com/CrudeOhio/roll20-daggerheart-obs-dice.git
  ```

### 2. Instalar el Userscript en tu navegador
1. Asegúrate de tener instalada la extensión **Violentmonkey** o **Tampermonkey** (en Chrome/Edge, con *Permitir scripts de usuario* activado en `chrome://extensions`).
2. Haz clic en el enlace directo para instalarlo con actualizaciones automáticas:
   - https://raw.githubusercontent.com/CrudeOhio/roll20-daggerheart-obs-dice/main/userscript/roll20-daggerheart-interceptor.user.js

### 3. Cargar el script y crear las fuentes en OBS Studio
1. Abre **OBS Studio** y ve a **Herramientas → Scripts**.
2. Pulsa **+** y selecciona `roll20-daggerheart-obs.lua` dentro de la carpeta que descargaste.
3. En la sección **General y crear fuentes**, pulsa únicamente los botones de las fuentes que quieras añadir a tu escena actual:
   - **Dados 3D** (`Daggerheart - Dados 3D`)
   - **Tarjeta persistente** (`Daggerheart - Tarjeta Persistente`)
   - **Tarjeta temporal** (`Daggerheart - Tarjeta Temporal`)
4. Usa el desplegable **Sección** (`Dados 3D`, `Tarjetas (Persistente / Temporal)`, `Avanzado`) para ajustar tamaños, retardo, tiempo mínimo en cola, escala o puerto, y pulsa **Actualizar fuentes existentes** para aplicar los cambios solo a las fuentes ya creadas.

### 4. Probar
- En Roll20 verás la barra flotante **OBS DADOS 3D** (puedes arrastrarla por la pantalla): al abrir Roll20 comprueba `/health` automáticamente y, al hacer una tirada desde tu ficha (o pulsar el icono de reenviar), el LED se pondrá **verde** (`OBS conectado (HTTP 200)`) y los dados y tarjetas aparecerán en OBS.
- Si necesitas una tirada de prueba manual sin abrir Roll20, activa **Mostrar botón de tirada de prueba** en la sección **Avanzado** del script en OBS.

---

## ⚙️ Parámetros de URL del Overlay y Puerto
- **Puerto por defecto:** `127.0.0.1:19455` (configurable en OBS; si lo cambias allí, actualiza `OBS_BASE_URL` en el userscript).
- **Parámetros soportados en `overlay/index.html`:**
  - `mode`: `dice`, `card` o `both`.
  - `persist`: `1` (tarjeta persistente) o `0` (tarjeta temporal) cuando `mode=card`.
  - `delay`: retardo en milisegundos antes de mostrar la tarjeta.
  - `queueDelay`: tiempo mínimo en pantalla por tirada cuando entran varias seguidas en cola.
  - `duration`: duración en milisegundos antes de limpiar dados o tarjeta temporal.
  - `size`: tamaño constante de los dados en píxeles (`60`–`400`).
  - `scale`: escala proporcional de la tarjeta (`0.5`–`2.0`).
  - `obs`: `1` para ocultar el panel de pruebas manuales dentro de OBS.
