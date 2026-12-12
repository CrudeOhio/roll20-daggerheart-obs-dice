# 🎲 Daggerheart 3D Dice Overlay para OBS (Roll20 & Demiplane)

Sistema 100% local y portátil (sin Node.js, Python ni ejecutables `.exe`) para capturar en tiempo real las tiradas de **Daggerheart** en **Roll20** (ficha de Demiplane Nexus) y mostrarlas con dados 3D sobre fondo transparente en **OBS Studio**.

> 💡 Proyecto desarrollado con **Vibe Coding**.

---

## 🌟 Características

- **Cero dependencias externas**: El puente HTTP local corre directamente dentro de **OBS Studio** mediante su motor nativo **LuaJIT** (`roll20-daggerheart-obs.lua`).
- **Dos fuentes independientes y sincronizadas en OBS**:
  - `Daggerheart - Dados 3D`: Dados poliédricos con físicas reales, tamaño constante en píxeles configurable y d4 tipo Cristal.
  - `Daggerheart - Tarjeta Tirada`: Pop-up estilo Roll20/Demiplane posicionable libremente (o usable sin dados).
- **Soporte completo de tiradas Daggerheart**:
  - **Dualidad (`2d12`)**: *Trait Roll*, *Attack Roll*, *Spellcast Roll*, *Reaction Roll* con detección de **Éxito con Esperanza**, **Éxito con Miedo** y **¡Éxito Crítico!**, además de dados extra de **Ventaja** y **Desventaja**.
  - **Estándar**: *Damage Roll*, *Rally Die*, *Feature Roll* y cualquier dado poliédrico (`d4`, `d6`, `d8`, `d10`, `d12`, `d20`).
- **Widget integrado en Roll20**: Barra minimalista arrastrable con indicador LED de conexión, botón de reenvío y adaptación automática a tema Light/Dark.
- **Actualización automática del Userscript**: Instalable en 1 clic desde GitHub con `@updateURL` y `@downloadURL`.

---

## 📁 Estructura del Proyecto

```text
roll20-daggerheart-obs-dice/
├── roll20-daggerheart-obs.lua                    # Script Lua para OBS (servidor HTTP local + auto-fuentes)
├── overlay/
│   ├── index.html                                # Vista 3D transparente para OBS
│   ├── styles.css                                # Estilos y temas (Hope, Fear, Critical, Damage, Rally)
│   └── app.js                                    # Motor 3D (Three.js + Cannon.js) y polling a OBS
├── userscript/
│   └── roll20-daggerheart-interceptor.user.js    # Userscript para Roll20 (v1.0.0, widget Light/Dark arrastrable)
└── README.md                                     # Guía de uso
```

---

## 🚀 Instalación en 4 pasos

### 1. Descargar el proyecto
Elige una de estas dos opciones para tener la carpeta en tu PC:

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

### 3. Cargar el script en OBS Studio
1. Abre **OBS Studio** y ve a **Herramientas → Scripts**.
2. Pulsa **+** y selecciona `roll20-daggerheart-obs.lua` dentro de la carpeta que descargaste.
3. Pulsa **Crear / Actualizar Fuentes en Escena Actual** para crear las dos fuentes sincronizadas (`Daggerheart - Dados 3D` y `Daggerheart - Tarjeta Tirada`), donde puedes ajustar el tamaño de los dados, el ancho/alto de la fuente y el retardo de la tarjeta.

### 4. Probar
- En OBS puedes pulsar **Enviar Tirada de Prueba al Overlay** dentro de *Herramientas → Scripts*.
- En Roll20 verás la barra flotante **OBS DADOS 3D** (puedes arrastrarla por la pantalla): al hacer una tirada desde tu ficha (o pulsar el icono de reenviar), el LED se pondrá **verde** (`OBS conectado (HTTP 200)`) y los dados aparecerán en OBS.

---

## ⚙️ Puerto por defecto
El puente HTTP local usa por defecto `127.0.0.1:19455` (configurable en las propiedades del script en OBS; si lo cambias allí, actualiza `OBS_ENDPOINT` en el userscript).
