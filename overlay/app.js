/**
 * Daggerheart 3D Dice Engine para OBS Studio
 * Desarrollado con Three.js + Cannon.js
 * Físicas poliédricas reales (ConvexPolyhedron), sombras transparentes, lanzamiento lateral y acabado resina.
 */

let scene, camera, renderer, world;
let diceEntities = [];
let audioCtx = null;
let currentRollTimer = null;
let bannerTimer = null;
let lastFrameTime = 0;

let viewMode = 'both'; // 'dice' | 'card' | 'both'
let persistCard = false;
let cardScale = 1;
let cardDelayMs = 2000;
let queueDelayMs = 2500;
let durationMs = 9000;
let diceSizePx = 180; // Tamaño constante del dado en píxeles (diámetro = 2.4 unidades)

const cardQueue = [];
let cardQueueTimer = null;
let swapTimer = null;
let lastCardShownAt = 0;

// Cachés para reutilizar geometrías, colisionadores y materiales entre tiradas
const geometryCache = new Map();
const materialCache = new Map();

// Materiales físicos compartidos
const dicePhysicsMat = new CANNON.Material('dice');
const tablePhysicsMat = new CANNON.Material('table');

/**
 * Inicializa la escena 3D, físicas y canales de comunicación.
 */
function init() {
    console.log('[OBS 3D Dice] Inicializando motor 3D Daggerheart...');

    const params = new URLSearchParams(window.location.search);
    if (window.obsstudio || params.get('obs') === '1') {
        document.getElementById('test-controls')?.classList.add('hidden');
    }

    const rawMode = (params.get('mode') || 'both').toLowerCase();
    viewMode = (rawMode === 'dice' || rawMode === 'card') ? rawMode : 'both';
    document.body.classList.add(`mode-${viewMode}`);

    persistCard = (viewMode === 'card') && (params.get('persist') === '1');
    if (persistCard) {
        document.body.classList.add('persist-card');
    }

    if (params.has('scale')) {
        const parsedScale = parseFloat(params.get('scale'));
        if (!Number.isNaN(parsedScale)) {
            cardScale = Math.min(2.0, Math.max(0.5, parsedScale));
        }
    }
    document.documentElement.style.setProperty('--card-scale', String(cardScale));

    if (params.has('delay')) {
        const parsedDelay = parseInt(params.get('delay'), 10);
        if (!Number.isNaN(parsedDelay)) cardDelayMs = Math.max(0, parsedDelay);
    }
    if (params.has('queueDelay')) {
        const parsedQueueDelay = parseInt(params.get('queueDelay'), 10);
        if (!Number.isNaN(parsedQueueDelay)) queueDelayMs = Math.min(15000, Math.max(0, parsedQueueDelay));
    }
    if (params.has('duration')) {
        const parsedDuration = parseInt(params.get('duration'), 10);
        if (!Number.isNaN(parsedDuration)) durationMs = Math.max(1000, parsedDuration);
    }
    if (params.has('size')) {
        const parsedSize = parseInt(params.get('size'), 10);
        if (!Number.isNaN(parsedSize)) diceSizePx = Math.min(400, Math.max(60, parsedSize));
    }

    // En modo 'card' no se inicializa WebGL/Three.js ni Cannon.js (consumo mínimo de GPU)
    if (viewMode === 'card') {
        setupCommunicationListeners();
        return;
    }

    // 1. Escena Three.js
    scene = new THREE.Scene();

    // 2. Cámara Ortográfica Cenital (suelo 100% plano y tamaño constante en píxeles)
    const { halfW, halfH } = getOrthoHalfExtents();
    camera = new THREE.OrthographicCamera(-halfW, halfW, halfH, -halfH, 0.1, 100);
    camera.up.set(0, 0, -1);
    camera.position.set(0, 22, 0);
    camera.lookAt(0, 0, 0);

    // 3. Renderizador WebGL transparente
    const canvas = document.getElementById('dice-canvas');
    renderer = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: true });
    renderer.setSize(window.innerWidth, window.innerHeight);
    renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    // 4. Iluminación de estudio RPG + Suelo transparente que recibe sombras reales
    scene.add(new THREE.HemisphereLight(0xf8fafc, 0x1e293b, 0.6));
    scene.add(new THREE.AmbientLight(0xffffff, 0.45));

    const dirLight = new THREE.DirectionalLight(0xffffff, 1.3);
    dirLight.position.set(8, 22, 10);
    dirLight.castShadow = true;
    dirLight.shadow.mapSize.width = 2048;
    dirLight.shadow.mapSize.height = 2048;
    dirLight.shadow.camera.left = -14;
    dirLight.shadow.camera.right = 14;
    dirLight.shadow.camera.top = 14;
    dirLight.shadow.camera.bottom = -14;
    dirLight.shadow.camera.near = 2;
    dirLight.shadow.camera.far = 45;
    dirLight.shadow.bias = -0.0005;
    scene.add(dirLight);

    const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.5);
    rimLight.position.set(-10, 10, -10);
    scene.add(rimLight);

    const shadowGround = new THREE.Mesh(
        new THREE.PlaneGeometry(40, 40),
        new THREE.ShadowMaterial({ opacity: 0.38 })
    );
    shadowGround.rotation.x = -Math.PI / 2;
    shadowGround.position.y = 0.001;
    shadowGround.receiveShadow = true;
    scene.add(shadowGround);

    // 5. Mundo Físico Cannon.js
    world = createPhysicsWorld((e) => {
        const relativeVelocity = e.contact.getImpactVelocityAlongNormal();
        if (relativeVelocity > 1.5) {
            playDiceClackSound(relativeVelocity);
        }
    });

    window.addEventListener('resize', onWindowResize);
    setupCommunicationListeners();
    lastFrameTime = performance.now();
    animate();
}

function getOrthoHalfExtents() {
    const pixelsPerUnit = diceSizePx / 2.4;
    return {
        halfW: (window.innerWidth / pixelsPerUnit) / 2,
        halfH: (window.innerHeight / pixelsPerUnit) / 2
    };
}

function getTableBounds() {
    const { halfW, halfH } = getOrthoHalfExtents();
    const margin = 0.2;

    return {
        minX: -halfW + margin,
        maxX: halfW - margin,
        minZ: -halfH + margin,
        maxZ: viewMode === 'both' ? Math.max(-halfH + 2.5, halfH - 4.2) : halfH - margin
    };
}

function createBoundingWall(targetWorld, x, y, z, rx, ry, rz) {
    const wallBody = new CANNON.Body({
        mass: 0,
        material: tablePhysicsMat,
        shape: new CANNON.Plane()
    });
    wallBody.position.set(x, y, z);
    wallBody.quaternion.setFromEuler(rx, ry, rz);
    targetWorld.addBody(wallBody);
    return wallBody;
}

function updateBoundingWalls(targetWorld) {
    if (!targetWorld || !targetWorld._walls) return;
    const b = getTableBounds();
    targetWorld._walls.top.position.set(0, 0, b.minZ);
    targetWorld._walls.bottom.position.set(0, 0, b.maxZ);
    targetWorld._walls.left.position.set(b.minX, 0, 0);
    targetWorld._walls.right.position.set(b.maxX, 0, 0);
}

function createPhysicsWorld(onGroundCollide) {
    const w = new CANNON.World();
    w.gravity.set(0, -35, 0);
    w.broadphase = new CANNON.NaiveBroadphase();
    w.solver.iterations = 14;

    w.addContactMaterial(new CANNON.ContactMaterial(dicePhysicsMat, tablePhysicsMat, {
        friction: 0.45,
        restitution: 0.32
    }));
    w.addContactMaterial(new CANNON.ContactMaterial(dicePhysicsMat, dicePhysicsMat, {
        friction: 0.35,
        restitution: 0.45
    }));

    const groundBody = new CANNON.Body({
        mass: 0,
        material: tablePhysicsMat,
        shape: new CANNON.Plane()
    });
    groundBody.quaternion.setFromAxisAngle(new CANNON.Vec3(1, 0, 0), -Math.PI / 2);
    w.addBody(groundBody);

    if (onGroundCollide) {
        groundBody.addEventListener('collide', onGroundCollide);
    }

    const b = getTableBounds();
    w._walls = {
        top: createBoundingWall(w, 0, 0, b.minZ, 0, 0, 0),
        bottom: createBoundingWall(w, 0, 0, b.maxZ, 0, Math.PI, 0),
        left: createBoundingWall(w, b.minX, 0, 0, 0, Math.PI / 2, 0),
        right: createBoundingWall(w, b.maxX, 0, 0, 0, -Math.PI / 2, 0)
    };

    return w;
}

/**
 * Sintetizador Web Audio API para choques de dados.
 */
function playDiceClackSound(intensity = 5) {
    try {
        if (!audioCtx) audioCtx = new (window.AudioContext || window.webkitAudioContext)();
        if (audioCtx.state === 'suspended') audioCtx.resume();

        const osc = audioCtx.createOscillator();
        const gain = audioCtx.createGain();

        const freq = 180 + Math.random() * 240;
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
        osc.frequency.exponentialRampToValueAtTime(40, audioCtx.currentTime + 0.08);

        const vol = Math.min(intensity / 15, 0.4);
        gain.gain.setValueAtTime(vol, audioCtx.currentTime);
        gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + 0.08);

        osc.connect(gain);
        gain.connect(audioCtx.destination);

        osc.start();
        osc.stop(audioCtx.currentTime + 0.08);
    } catch (e) {
        // Audio bloqueado sin interacción previa
    }
}

/**
 * Construye una geometría de d4 tipo Cristal (prisma rectangular de 4 caras numeradas + puntas piramidales).
 * Siempre reposa plano sobre una de sus 4 caras principales sin quedar apuntando hacia arriba.
 */
function createCrystalD4Geometry(radius = 1.2) {
    const s = radius * 0.62;
    const halfBody = radius * 0.85;
    const tipX = radius * 1.48;

    const ringRight = [
        new THREE.Vector3(halfBody, s, s),
        new THREE.Vector3(halfBody, -s, s),
        new THREE.Vector3(halfBody, -s, -s),
        new THREE.Vector3(halfBody, s, -s)
    ];
    const ringLeft = [
        new THREE.Vector3(-halfBody, s, s),
        new THREE.Vector3(-halfBody, -s, s),
        new THREE.Vector3(-halfBody, -s, -s),
        new THREE.Vector3(-halfBody, s, -s)
    ];
    const rightTip = new THREE.Vector3(tipX, 0, 0);
    const leftTip = new THREE.Vector3(-tipX, 0, 0);

    const positions = [];
    const pushOrientedTri = (a, b, c) => {
        const ab = new THREE.Vector3().subVectors(b, a);
        const ac = new THREE.Vector3().subVectors(c, a);
        const n = new THREE.Vector3().crossVectors(ab, ac);
        const centroid = new THREE.Vector3().add(a).add(b).add(c).multiplyScalar(1 / 3);
        if (n.dot(centroid) < 0) {
            positions.push(a.x, a.y, a.z, c.x, c.y, c.z, b.x, b.y, b.z);
        } else {
            positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
        }
    };

    for (let i = 0; i < 4; i++) {
        const next = (i + 1) % 4;
        // 4 caras rectangulares laterales (numeradas 1..4)
        pushOrientedTri(ringLeft[i], ringRight[i], ringRight[next]);
        pushOrientedTri(ringLeft[i], ringRight[next], ringLeft[next]);

        // Puntas de cristal en ambos extremos
        pushOrientedTri(rightTip, ringRight[i], ringRight[next]);
        pushOrientedTri(leftTip, ringLeft[next], ringLeft[i]);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.computeVertexNormals();
    return geo;
}

/**
 * Construye una geometría exacta de trapezoedro pentagonal (d10) con 10 caras planas.
 */
function createD10Geometry(radius = 1.2) {
    const hTop = radius * 1.18;
    const hRim = hTop * Math.pow(Math.tan(Math.PI / 10), 2);
    const rimR = radius * 1.05;

    const topApex = new THREE.Vector3(0, hTop, 0);
    const botApex = new THREE.Vector3(0, -hTop, 0);
    const ring = [];

    for (let i = 0; i < 10; i++) {
        const angle = (i * Math.PI) / 5;
        const y = (i % 2 === 0 ? 1 : -1) * hRim;
        ring.push(new THREE.Vector3(rimR * Math.cos(angle), y, rimR * Math.sin(angle)));
    }

    const positions = [];
    const pushOrientedTri = (a, b, c) => {
        const ab = new THREE.Vector3().subVectors(b, a);
        const ac = new THREE.Vector3().subVectors(c, a);
        const n = new THREE.Vector3().crossVectors(ab, ac);
        const centroid = new THREE.Vector3().add(a).add(b).add(c).multiplyScalar(1 / 3);
        if (n.dot(centroid) < 0) {
            positions.push(a.x, a.y, a.z, c.x, c.y, c.z, b.x, b.y, b.z);
        } else {
            positions.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
        }
    };

    for (let i = 0; i < 5; i++) {
        const v0 = ring[(i * 2) % 10];
        const v1 = ring[(i * 2 + 1) % 10];
        const v2 = ring[(i * 2 + 2) % 10];
        const v3 = ring[(i * 2 + 3) % 10];

        pushOrientedTri(topApex, v0, v1);
        pushOrientedTri(topApex, v1, v2);
        pushOrientedTri(botApex, v1, v2);
        pushOrientedTri(botApex, v2, v3);
    }

    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.computeVertexNormals();
    return geo;
}

/**
 * Agrupa triángulos coplanares en caras lógicas, proyecta UVs centrados y construye el ConvexPolyhedron real.
 */
function buildGroupedPolyhedron(baseGeometry) {
    const nonIndexed = baseGeometry.index ? baseGeometry.toNonIndexed() : baseGeometry.clone();
    const posAttr = nonIndexed.getAttribute('position');
    const faceGroups = [];

    for (let i = 0; i < posAttr.count; i += 3) {
        const a = new THREE.Vector3().fromBufferAttribute(posAttr, i);
        const b = new THREE.Vector3().fromBufferAttribute(posAttr, i + 1);
        const c = new THREE.Vector3().fromBufferAttribute(posAttr, i + 2);

        const ab = new THREE.Vector3().subVectors(b, a);
        const ac = new THREE.Vector3().subVectors(c, a);
        const normal = new THREE.Vector3().crossVectors(ab, ac).normalize();

        let group = faceGroups.find((g) => g.normal.dot(normal) > 0.998);
        if (!group) {
            group = { normal: normal.clone(), verts: [] };
            faceGroups.push(group);
        }
        group.verts.push(a, b, c);
    }

    const groupedPositions = [];
    const groupedNormals = [];
    const groupedUvs = [];
    const faceNormals = [];

    // Vértices únicos y caras poligonales para CANNON.ConvexPolyhedron
    const uniqueVerts = [];
    const vertIndexMap = new Map();
    const getOrAddVertIndex = (v) => {
        const key = `${Math.round(v.x * 1000)},${Math.round(v.y * 1000)},${Math.round(v.z * 1000)}`;
        if (vertIndexMap.has(key)) return vertIndexMap.get(key);
        const idx = uniqueVerts.length;
        uniqueVerts.push(new CANNON.Vec3(v.x, v.y, v.z));
        vertIndexMap.set(key, idx);
        return idx;
    };
    const cannonFaces = [];

    const outGeo = new THREE.BufferGeometry();
    let vertexOffset = 0;

    faceGroups.forEach((group, faceIndex) => {
        const N = group.normal;
        faceNormals.push(N.clone());

        const centroid = new THREE.Vector3();
        group.verts.forEach((v) => centroid.add(v));
        centroid.divideScalar(group.verts.length);

        const upRef = Math.abs(N.y) > 0.9
            ? new THREE.Vector3(0, 0, -1)
            : new THREE.Vector3(0, 1, 0);
        const U = new THREE.Vector3().crossVectors(upRef, N).normalize();
        const V = new THREE.Vector3().crossVectors(N, U).normalize();

        let maxR = 0.001;
        const faceUnique = new Map();
        const projected = group.verts.map((v) => {
            const rel = new THREE.Vector3().subVectors(v, centroid);
            const u = rel.dot(U);
            const w = rel.dot(V);
            maxR = Math.max(maxR, Math.hypot(u, w));

            const vIdx = getOrAddVertIndex(v);
            if (!faceUnique.has(vIdx)) {
                faceUnique.set(vIdx, Math.atan2(w, u));
            }
            return { u, w };
        });

        // Orden antihorario alrededor de la normal exterior N
        const orderedPoly = Array.from(faceUnique.entries())
            .sort((a, b) => a[1] - b[1])
            .map((entry) => entry[0]);
        cannonFaces.push(orderedPoly);

        const scale = 1 / (2.15 * maxR);
        group.verts.forEach((v, idx) => {
            groupedPositions.push(v.x, v.y, v.z);
            groupedNormals.push(N.x, N.y, N.z);
            groupedUvs.push(0.5 + projected[idx].u * scale, 0.5 + projected[idx].w * scale);
        });

        outGeo.addGroup(vertexOffset, group.verts.length, faceIndex);
        vertexOffset += group.verts.length;
    });

    outGeo.setAttribute('position', new THREE.Float32BufferAttribute(groupedPositions, 3));
    outGeo.setAttribute('normal', new THREE.Float32BufferAttribute(groupedNormals, 3));
    outGeo.setAttribute('uv', new THREE.Float32BufferAttribute(groupedUvs, 2));

    const cannonShape = new CANNON.ConvexPolyhedron(uniqueVerts, cannonFaces);
    return { geometry: outGeo, faceNormals, cannonShape };
}

function getDieGeometryData(dieType) {
    const normalized = String(dieType || 'd12').toLowerCase();
    if (geometryCache.has(normalized)) {
        return geometryCache.get(normalized);
    }

    const radius = 1.2;
    let baseGeo;
    if (normalized === 'd4') {
        baseGeo = createCrystalD4Geometry(radius);
    } else if (normalized === 'd6') {
        baseGeo = new THREE.BoxGeometry(radius * 1.45, radius * 1.45, radius * 1.45);
    } else if (normalized === 'd8') {
        baseGeo = new THREE.OctahedronGeometry(radius * 1.12);
    } else if (normalized === 'd10') {
        baseGeo = createD10Geometry(radius);
    } else if (normalized === 'd20') {
        baseGeo = new THREE.IcosahedronGeometry(radius * 1.05);
    } else {
        baseGeo = new THREE.DodecahedronGeometry(radius);
    }

    const data = buildGroupedPolyhedron(baseGeo);
    if (normalized === 'd4') {
        // Solo las 4 caras laterales del prisma llevan números; las 8 caras de las puntas van lisas
        data.numberedFaceIndices = data.faceNormals
            .map((n, idx) => (Math.abs(n.x) < 0.2 ? idx : -1))
            .filter((idx) => idx !== -1);
    } else {
        data.numberedFaceIndices = data.faceNormals.map((_, idx) => idx);
    }
    baseGeo.dispose();
    geometryCache.set(normalized, data);
    return data;
}

/**
 * Paleta base limpia por rol del dado (Hope dorado y Fear azul como en Roll20).
 */
function getRolePalette(role) {
    const palettes = {
        hope: { base: '#e5a93c', edge: '#fde68a', text: '#0f172a', stroke: '#fde68a' },
        fear: { base: '#1d68ad', edge: '#60a5fa', text: '#ffffff', stroke: '#082f49' },
        advantage: { base: '#15803d', edge: '#4ade80', text: '#ecfdf5', stroke: '#052e16' },
        disadvantage: { base: '#9f1239', edge: '#fb7185', text: '#fff1f2', stroke: '#4c0519' },
        damage: { base: '#991b1b', edge: '#ef4444', text: '#ffffff', stroke: '#450a0a' },
        rally: { base: '#334155', edge: '#94a3b8', text: '#ffffff', stroke: '#0f172a' },
        standard: { base: '#334155', edge: '#94a3b8', text: '#ffffff', stroke: '#0f172a' },
        generic: { base: '#334155', edge: '#94a3b8', text: '#f8fafc', stroke: '#0f172a' }
    };
    return palettes[role] || palettes.generic;
}

/**
 * Genera (y cachea) un material liso (sin número) para las puntas del d4 cristal.
 */
function createBlankFaceMaterial(role = 'generic') {
    const key = `${role}:blank`;
    if (materialCache.has(key)) {
        return materialCache.get(key);
    }

    const { base, edge, stroke } = getRolePalette(role);
    const size = 256;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');

    const grad = ctx.createRadialGradient(128, 128, 20, 128, 128, 140);
    grad.addColorStop(0, edge);
    grad.addColorStop(0.6, base);
    grad.addColorStop(1, stroke);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    const tex = new THREE.CanvasTexture(canvas);
    const material = new THREE.MeshPhysicalMaterial({
        map: tex,
        roughness: 0.22,
        metalness: 0.25,
        clearcoat: 0.85,
        clearcoatRoughness: 0.12
    });
    materialCache.set(key, material);
    return material;
}

/**
 * Genera (y cachea) un material resina/acrílico pulido con el número grabado en la cara.
 */
function createNumberedFaceMaterial(numberVal, role = 'generic') {
    const key = `${role}:${numberVal}`;
    if (materialCache.has(key)) {
        return materialCache.get(key);
    }

    const { base, edge, text, stroke } = getRolePalette(role);
    const size = 512;

    const albedoCanvas = document.createElement('canvas');
    albedoCanvas.width = size;
    albedoCanvas.height = size;
    const ctx = albedoCanvas.getContext('2d');

    const grad = ctx.createRadialGradient(256, 256, 40, 256, 256, 270);
    grad.addColorStop(0, edge);
    grad.addColorStop(0.55, base);
    grad.addColorStop(1, stroke);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);

    ctx.strokeStyle = 'rgba(255, 255, 255, 0.22)';
    ctx.lineWidth = 10;
    ctx.strokeRect(18, 18, size - 36, size - 36);

    const label = String(numberVal);
    const fontSize = label.length >= 2 ? 156 : 184;
    ctx.font = `900 ${fontSize}px "Cinzel", Georgia, serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    ctx.lineJoin = 'round';
    ctx.lineWidth = 14;
    ctx.strokeStyle = stroke;
    ctx.strokeText(label, 256, 252);

    ctx.fillStyle = text;
    ctx.fillText(label, 256, 252);

    if (label === '6' || label === '9') {
        ctx.fillStyle = text;
        ctx.fillRect(216, 352, 80, 12);
    }

    const bumpCanvas = document.createElement('canvas');
    bumpCanvas.width = size;
    bumpCanvas.height = size;
    const bCtx = bumpCanvas.getContext('2d');
    bCtx.fillStyle = '#c8c8c8';
    bCtx.fillRect(0, 0, size, size);
    bCtx.font = `900 ${fontSize}px "Cinzel", Georgia, serif`;
    bCtx.textAlign = 'center';
    bCtx.textBaseline = 'middle';
    bCtx.fillStyle = '#202020';
    bCtx.fillText(label, 256, 252);
    if (label === '6' || label === '9') {
        bCtx.fillRect(216, 352, 80, 12);
    }

    const albedoTex = new THREE.CanvasTexture(albedoCanvas);
    albedoTex.anisotropy = 4;
    const bumpTex = new THREE.CanvasTexture(bumpCanvas);

    const material = new THREE.MeshPhysicalMaterial({
        map: albedoTex,
        bumpMap: bumpTex,
        bumpScale: 0.04,
        roughness: 0.22,
        metalness: 0.25,
        clearcoat: 0.85,
        clearcoatRoughness: 0.12
    });

    materialCache.set(key, material);
    return material;
}

/**
 * Pre-simula la tirada con poliedros reales para que el dado rebote sobre sus aristas
 * y caiga de forma 100% natural mostrando el número exacto de Roll20.
 */
function preSimulateAndBuildDice(diceToRoll) {
    const scratchWorld = createPhysicsWorld(null);
    const count = diceToRoll.length;
    const configs = [];

    const bounds = getTableBounds();
    const spanX = Math.max(3, bounds.maxX - bounds.minX);
    const centerZ = (bounds.minZ + bounds.maxZ) / 2;
    const minSafeZ = bounds.minZ + 1.3;
    const maxSafeZ = Math.max(minSafeZ, bounds.maxZ - 1.3);

    diceToRoll.forEach((dieData, index) => {
        const role = dieData.role || (index === 0 ? 'hope' : index === 1 ? 'fear' : 'generic');
        const dieType = String(dieData.type || 'd12').toLowerCase();
        const targetValue = Math.max(1, parseInt(dieData.value, 10) || 1);
        const geoData = getDieGeometryData(dieType);

        // Lanzamiento lateral proporcional al tamaño actual de la fuente en OBS
        const rawZ = centerZ + (index - (count - 1) / 2) * 2.3 + (Math.random() - 0.5) * 0.8;
        const spreadZ = Math.min(maxSafeZ, Math.max(minSafeZ, rawZ));
        const startX = Math.min(bounds.maxX - 1.5, bounds.minX + 1.4 + index * 0.35);

        const startPos = new CANNON.Vec3(
            startX,
            4.0 + Math.random() * 1.4,
            spreadZ
        );
        const baseVx = Math.min(11.5, Math.max(4.5, spanX * 0.42));
        const startVel = new CANNON.Vec3(
            baseVx + Math.random() * 2.2,
            1.4 + Math.random() * 1.8,
            (Math.random() - 0.5) * 3.0
        );
        const startAngVel = new CANNON.Vec3(
            (Math.random() > 0.5 ? 1 : -1) * (10 + Math.random() * 10),
            (Math.random() > 0.5 ? 1 : -1) * (10 + Math.random() * 10),
            (Math.random() > 0.5 ? 1 : -1) * (10 + Math.random() * 10)
        );
        const randEuler = new THREE.Euler(
            Math.random() * Math.PI * 2,
            Math.random() * Math.PI * 2,
            Math.random() * Math.PI * 2
        );
        const q0 = new THREE.Quaternion().setFromEuler(randEuler);
        const startQuat = new CANNON.Quaternion(q0.x, q0.y, q0.z, q0.w);

        const simBody = new CANNON.Body({
            mass: 1.5,
            material: dicePhysicsMat,
            shape: geoData.cannonShape,
            linearDamping: 0.12,
            angularDamping: 0.14
        });
        simBody.position.copy(startPos);
        simBody.quaternion.copy(startQuat);
        simBody.velocity.copy(startVel);
        simBody.angularVelocity.copy(startAngVel);
        scratchWorld.addBody(simBody);

        configs.push({
            role,
            dieType,
            targetValue,
            geoData,
            startPos,
            startQuat,
            startVel,
            startAngVel,
            simBody
        });
    });

    // Avanzar 220 pasos fijos (~3.6s) para garantizar que todos los poliedros reposen planos
    for (let step = 0; step < 220; step++) {
        scratchWorld.step(1 / 60);
    }

    const upVector = new THREE.Vector3(0, 1, 0);

    return configs.map((cfg) => {
        const endQuat = new THREE.Quaternion(
            cfg.simBody.quaternion.x,
            cfg.simBody.quaternion.y,
            cfg.simBody.quaternion.z,
            cfg.simBody.quaternion.w
        );

        const faceNormals = cfg.geoData.faceNormals;
        const numberedIndices = cfg.geoData.numberedFaceIndices || faceNormals.map((_, idx) => idx);

        let topFaceIndex = numberedIndices[0];
        let maxDot = -Infinity;
        numberedIndices.forEach((idx) => {
            const worldN = faceNormals[idx].clone().applyQuaternion(endQuat);
            const d = worldN.dot(upVector);
            if (d > maxDot) {
                maxDot = d;
                topFaceIndex = idx;
            }
        });

        const faceNumbers = Array.from({ length: numberedIndices.length }, (_, i) => i + 1);
        const clampedTarget = Math.min(numberedIndices.length, Math.max(1, cfg.targetValue));
        const topSlot = numberedIndices.indexOf(topFaceIndex);
        const targetSlot = clampedTarget - 1;
        [faceNumbers[topSlot], faceNumbers[targetSlot]] = [faceNumbers[targetSlot], faceNumbers[topSlot]];

        const materials = faceNormals.map((_, idx) => {
            const slot = numberedIndices.indexOf(idx);
            if (slot === -1) return createBlankFaceMaterial(cfg.role);
            return createNumberedFaceMaterial(faceNumbers[slot], cfg.role);
        });
        const mesh = new THREE.Mesh(cfg.geoData.geometry, materials);
        mesh.castShadow = true;
        mesh.receiveShadow = true;

        const body = new CANNON.Body({
            mass: 1.5,
            material: dicePhysicsMat,
            shape: cfg.geoData.cannonShape,
            linearDamping: 0.12,
            angularDamping: 0.14
        });
        body.position.copy(cfg.startPos);
        body.quaternion.copy(cfg.startQuat);
        body.velocity.copy(cfg.startVel);
        body.angularVelocity.copy(cfg.startAngVel);

        return {
            mesh,
            body,
            topFaceNormal: faceNormals[topFaceIndex].clone(),
            settleBlend: 0
        };
    });
}

/**
 * Limpia los dados y oculta el banner actual.
 */
function clearDice(preserveCard = false) {
    if (scene && world) {
        diceEntities.forEach(({ mesh, body }) => {
            scene.remove(mesh);
            world.remove(body);
        });
    }
    diceEntities = [];

    if (!preserveCard) {
        document.getElementById('ui-container')?.classList.add('hidden');
        cardQueue.length = 0;
        if (cardQueueTimer) {
            clearTimeout(cardQueueTimer);
            cardQueueTimer = null;
        }
        if (swapTimer) {
            clearTimeout(swapTimer);
            swapTimer = null;
        }
    }

    if (bannerTimer) {
        clearTimeout(bannerTimer);
        bannerTimer = null;
    }
    if (currentRollTimer) {
        clearTimeout(currentRollTimer);
        currentRollTimer = null;
    }
}

/**
 * Muestra o reemplaza la tarjeta en modo 'card' con animación suave cuando ya había una visible.
 */
function displayCardWithTransition(payload, skipAnimation = false) {
    const uiContainer = document.getElementById('ui-container');
    if (!uiContainer) return;

    if (swapTimer) {
        clearTimeout(swapTimer);
        swapTimer = null;
    }
    if (currentRollTimer) {
        clearTimeout(currentRollTimer);
        currentRollTimer = null;
    }

    const isCurrentlyVisible = !uiContainer.classList.contains('hidden');

    if (isCurrentlyVisible && !skipAnimation) {
        uiContainer.classList.remove('card-swap-in');
        uiContainer.classList.add('card-swap-out');

        swapTimer = setTimeout(() => {
            swapTimer = null;
            showOutcomeBanner(payload);
            uiContainer.classList.remove('card-swap-out');
            void uiContainer.offsetWidth;
            uiContainer.classList.add('card-swap-in');
            lastCardShownAt = performance.now();
        }, 180);
    } else {
        uiContainer.classList.remove('card-swap-out', 'card-swap-in');
        showOutcomeBanner(payload);
        lastCardShownAt = performance.now();
    }
}

function scheduleCardQueuePump() {
    if (cardQueueTimer !== null || cardQueue.length === 0) return;

    const uiContainer = document.getElementById('ui-container');
    const isVisible = uiContainer && !uiContainer.classList.contains('hidden');

    let waitMs = cardDelayMs;
    if (isVisible) {
        const elapsed = performance.now() - lastCardShownAt;
        if (queueDelayMs > 0 && elapsed < queueDelayMs) {
            waitMs = queueDelayMs - elapsed;
        }
    }

    cardQueueTimer = setTimeout(() => {
        cardQueueTimer = null;
        if (cardQueue.length === 0) return;

        const nextPayload = cardQueue.shift();
        displayCardWithTransition(nextPayload, false);

        if (cardQueue.length > 0) {
            scheduleCardQueuePump();
        } else if (!persistCard) {
            currentRollTimer = setTimeout(() => {
                clearDice(false);
            }, durationMs);
        }
    }, waitMs);
}

function enqueueCardRoll(payload) {
    cardQueue.push(payload);
    if (currentRollTimer) {
        clearTimeout(currentRollTimer);
        currentRollTimer = null;
    }
    scheduleCardQueuePump();
}

/**
 * Lanza físicamente los dados y programa el banner de resultado según el modo activo.
 */
function renderRollPayload(payload, options = {}) {
    const immediate = Boolean(options.immediate);
    const isPersistentCard = (viewMode === 'card' && persistCard);

    if (viewMode === 'card') {
        console.log(`[OBS 3D Dice] Encolando tarjeta (persist=${isPersistentCard}, immediate=${immediate}):`, payload);
        if (immediate) {
            displayCardWithTransition(payload, true);
        } else {
            enqueueCardRoll(payload);
        }
        return;
    }

    clearDice(isPersistentCard);
    console.log(`[OBS 3D Dice] Renderizando tirada (modo=${viewMode}, persist=${isPersistentCard}):`, payload);

    if (scene && world) {
        const diceToRoll = payload.dice || [];
        if (diceToRoll.length > 0) {
            const built = preSimulateAndBuildDice(diceToRoll);
            built.forEach((entity) => {
                scene.add(entity.mesh);
                world.addBody(entity.body);
                diceEntities.push(entity);
            });
        }
    }

    if (viewMode !== 'dice') {
        const effectiveDelay = immediate ? 0 : cardDelayMs;
        if (effectiveDelay === 0) {
            showOutcomeBanner(payload);
        } else {
            bannerTimer = setTimeout(() => {
                showOutcomeBanner(payload);
            }, effectiveDelay);
        }
    }

    currentRollTimer = setTimeout(() => {
        clearDice(false);
    }, durationMs);
}

/**
 * Genera el icono SVG facetado estilo Roll20 / Demiplane para cada dado en la tarjeta.
 */
function createDieIconElement(die) {
    const role = die.role || 'generic';
    const dieType = (die.type || 'd6').toLowerCase();

    const styleMap = {
        hope: { fill: '#f5be58', line: '#ffffff', textClass: 'dh-die-value--dark' },
        fear: { fill: '#216eb5', line: '#ffffff', textClass: 'dh-die-value--light' },
        advantage: { fill: '#16a34a', line: '#ffffff', textClass: 'dh-die-value--light' },
        disadvantage: { fill: '#dc2626', line: '#ffffff', textClass: 'dh-die-value--light' },
        damage: { fill: '#7f1d1d', line: '#fca5a5', textClass: 'dh-die-value--light' },
        rally: { fill: '#334155', line: '#cbd5e1', textClass: 'dh-die-value--light' },
        standard: { fill: '#334155', line: '#cbd5e1', textClass: 'dh-die-value--light' },
        generic: { fill: '#334155', line: '#cbd5e1', textClass: 'dh-die-value--light' }
    };
    const st = styleMap[role] || styleMap.generic;

    const shapes = {
        d12: `<polygon points="50,5 76,14 93,36 93,64 76,86 50,95 24,86 7,64 7,36 24,14" fill="${st.fill}" stroke="${st.line}" stroke-width="4" stroke-linejoin="round"/>
              <polygon points="50,24 75,42 65,72 35,72 25,42" fill="none" stroke="${st.line}" stroke-width="2.5" stroke-linejoin="round"/>
              <line x1="50" y1="5" x2="50" y2="24" stroke="${st.line}" stroke-width="2.5"/>
              <line x1="93" y1="36" x2="75" y2="42" stroke="${st.line}" stroke-width="2.5"/>
              <line x1="76" y1="86" x2="65" y2="72" stroke="${st.line}" stroke-width="2.5"/>
              <line x1="24" y1="86" x2="35" y2="72" stroke="${st.line}" stroke-width="2.5"/>
              <line x1="7" y1="36" x2="25" y2="42" stroke="${st.line}" stroke-width="2.5"/>`,
        d6: `<polygon points="50,8 88,28 88,72 50,92 12,72 12,28" fill="${st.fill}" stroke="${st.line}" stroke-width="4" stroke-linejoin="round"/>
             <polyline points="12,28 50,48 88,28" fill="none" stroke="${st.line}" stroke-width="2.5"/>
             <line x1="50" y1="48" x2="50" y2="92" stroke="${st.line}" stroke-width="2.5"/>`,
        d4: `<polygon points="50,10 90,82 10,82" fill="${st.fill}" stroke="${st.line}" stroke-width="4" stroke-linejoin="round"/>
             <line x1="50" y1="10" x2="50" y2="82" stroke="${st.line}" stroke-width="2"/>`,
        d8: `<polygon points="50,6 90,50 50,94 10,50" fill="${st.fill}" stroke="${st.line}" stroke-width="4" stroke-linejoin="round"/>
             <polygon points="50,6 76,50 50,94 24,50" fill="none" stroke="${st.line}" stroke-width="2.5"/>
             <line x1="10" y1="50" x2="90" y2="50" stroke="${st.line}" stroke-width="2"/>`,
        d20: `<polygon points="50,6 88,28 88,72 50,94 12,72 12,28" fill="${st.fill}" stroke="${st.line}" stroke-width="4" stroke-linejoin="round"/>
              <polygon points="50,20 78,68 22,68" fill="none" stroke="${st.line}" stroke-width="2.5" stroke-linejoin="round"/>
              <line x1="50" y1="6" x2="50" y2="20" stroke="${st.line}" stroke-width="2"/>
              <line x1="88" y1="72" x2="78" y2="68" stroke="${st.line}" stroke-width="2"/>
              <line x1="12" y1="72" x2="22" y2="68" stroke="${st.line}" stroke-width="2"/>`
    };

    const svgInner = shapes[dieType] || shapes[role === 'hope' || role === 'fear' ? 'd12' : 'd6'];
    const wrap = document.createElement('div');
    wrap.className = 'dh-die-icon';
    wrap.innerHTML = `<svg viewBox="0 0 100 100" aria-hidden="true">${svgInner}</svg><span class="dh-die-value ${st.textClass}">${die.value}</span>`;
    return wrap;
}

/**
 * Muestra la tarjeta estilo Roll20 / Demiplane Daggerheart.
 */
function showOutcomeBanner(payload) {
    const uiContainer = document.getElementById('ui-container');
    const outcomeCard = document.getElementById('outcome-card');
    const sourceEl = document.getElementById('roll-source');
    const nameEl = document.getElementById('roll-name');
    const rerollEl = document.getElementById('roll-reroll');
    const outcomePill = document.getElementById('outcome-pill');
    const charBadge = document.getElementById('character-badge');
    const breakdownEl = document.getElementById('dice-breakdown');
    const totalValEl = document.getElementById('total-val');

    charBadge.innerText = payload.character || 'Jugador';
    sourceEl.innerText = payload.rollSource || payload.rollType || 'DAGGERHEART';
    nameEl.innerText = payload.rollLabel || payload.title || 'TIRADA';
    totalValEl.innerText = payload.total ?? '-';

    const isReroll = payload.isReroll === true
        || /\breroll\b/i.test(payload.rollLabel || '')
        || /\breroll\b/i.test(payload.title || '');
    if (rerollEl) {
        rerollEl.classList.toggle('hidden', !isReroll);
    }

    const isDuality = payload.isDuality === true
        || payload.outcome === 'HOPE'
        || payload.outcome === 'FEAR'
        || payload.outcome === 'CRITICAL';

    breakdownEl.innerHTML = '';
    const diceList = payload.dice || [];
    diceList.forEach((die) => {
        breakdownEl.appendChild(createDieIconElement(die));
    });

    if (typeof payload.modifier === 'number') {
        const modSpan = document.createElement('span');
        modSpan.className = 'dh-mod-text';
        modSpan.innerText = payload.modifier >= 0 ? `+${payload.modifier}` : `${payload.modifier}`;
        breakdownEl.appendChild(modSpan);
    }

    outcomeCard.className = 'outcome-card';
    if (isDuality) {
        outcomeCard.classList.add('has-outcome-tab');
        if (payload.outcome === 'CRITICAL') {
            outcomeCard.classList.add('critical-theme');
            outcomePill.innerText = 'CRITICAL SUCCESS';
        } else if (payload.outcome === 'HOPE') {
            outcomeCard.classList.add('hope-theme');
            outcomePill.innerText = 'WITH HOPE';
        } else {
            outcomeCard.classList.add('fear-theme');
            outcomePill.innerText = 'WITH FEAR';
        }
        outcomePill.classList.remove('hidden');
    } else {
        outcomePill.innerText = '';
        outcomePill.classList.add('hidden');
        if (payload.rollType === 'DAMAGE' || payload.outcome === 'DAMAGE') {
            outcomeCard.classList.add('damage-theme');
        } else if (payload.rollType === 'RALLY' || payload.outcome === 'RALLY') {
            outcomeCard.classList.add('rally-theme');
        } else {
            outcomeCard.classList.add('standard-theme');
        }
    }

    uiContainer.classList.remove('hidden');
}

/**
 * Escuchadores de BroadcastChannel y polling HTTP hacia el script Lua de OBS.
 */
function setupCommunicationListeners() {
    const channel = new BroadcastChannel('daggerheart_obs_dice');
    channel.onmessage = (event) => {
        if (event.data) {
            renderRollPayload(event.data);
        }
    };

    const baseUrl = window.location.protocol.startsWith('http')
        ? ''
        : 'http://127.0.0.1:19455';
    let lastSeq = null;
    let pollingInFlight = false;

    setInterval(async () => {
        if (pollingInFlight) return;
        pollingInFlight = true;
        try {
            const query = lastSeq === null ? '' : `?since=${lastSeq}`;
            const res = await fetch(`${baseUrl}/latest${query}`, { cache: 'no-store' });
            if (!res.ok) return;
            const data = await res.json();

            if (typeof data.seq === 'number') {
                if (lastSeq === null) {
                    lastSeq = data.seq;
                    if (viewMode === 'card' && persistCard && data.roll) {
                        renderRollPayload(data.roll, { immediate: true });
                    }
                } else if (data.seq > lastSeq) {
                    lastSeq = data.seq;
                    if (data.roll) {
                        renderRollPayload(data.roll);
                    }
                }
            }
        } catch (e) {
            // Silencioso si el servidor Lua aún no está listo
        } finally {
            pollingInFlight = false;
        }
    }, 200);
}

function onWindowResize() {
    const { halfW, halfH } = getOrthoHalfExtents();
    camera.left = -halfW;
    camera.right = halfW;
    camera.top = halfH;
    camera.bottom = -halfH;
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);
    updateBoundingWalls(world);
}

function animate() {
    requestAnimationFrame(animate);

    const now = performance.now();
    const dt = Math.min((now - lastFrameTime) / 1000, 0.05);
    lastFrameTime = now;

    // Paso fijo 1/60 para coincidir exactamente con la pre-simulación determinista
    world.step(1 / 60, dt, 4);

    const upVector = new THREE.Vector3(0, 1, 0);

    for (let i = 0; i < diceEntities.length; i++) {
        const entity = diceEntities[i];
        const { mesh, body, topFaceNormal } = entity;
        mesh.position.copy(body.position);

        const bodyQuat = new THREE.Quaternion(
            body.quaternion.x,
            body.quaternion.y,
            body.quaternion.z,
            body.quaternion.w
        );

        const speed = body.velocity.length() + body.angularVelocity.length();
        if (speed < 1.2) {
            const worldTop = topFaceNormal.clone().applyQuaternion(bodyQuat).normalize();
            const flatAlign = new THREE.Quaternion().setFromUnitVectors(worldTop, upVector);
            const flatQuat = flatAlign.multiply(bodyQuat.clone());

            entity.settleBlend = Math.min(1, entity.settleBlend + dt * 4.5);
            mesh.quaternion.copy(bodyQuat).slerp(flatQuat, entity.settleBlend);

            if (speed < 0.15) {
                body.velocity.set(0, 0, 0);
                body.angularVelocity.set(0, 0, 0);
            }
        } else {
            entity.settleBlend = 0;
            mesh.quaternion.copy(bodyQuat);
        }
    }

    renderer.render(scene, camera);
}

/**
 * Pruebas manuales desde los botones del overlay.
 */
function testRoll(type = 'HOPE') {
    let payload;
    if (type === 'HOPE') {
        const h = 9, f = 4;
        payload = {
            system: 'daggerheart',
            isDuality: true,
            rollType: 'TRAIT',
            rollSource: 'Agility',
            rollLabel: 'Trait Roll',
            character: 'Aria la Esperanza',
            outcome: 'HOPE',
            outcomeLabel: 'WITH HOPE',
            hopeValue: h,
            fearValue: f,
            modifier: 2,
            total: h + f + 2,
            dice: [
                { type: 'd12', role: 'hope', value: h },
                { type: 'd12', role: 'fear', value: f }
            ]
        };
    } else if (type === 'FEAR') {
        const h = 3, f = 11;
        payload = {
            system: 'daggerheart',
            isDuality: true,
            rollType: 'ATTACK',
            rollSource: 'Scepter',
            rollLabel: 'Attack Roll',
            character: 'Kael el Temido',
            outcome: 'FEAR',
            outcomeLabel: 'WITH FEAR',
            hopeValue: h,
            fearValue: f,
            modifier: 2,
            total: h + f + 2,
            dice: [
                { type: 'd12', role: 'hope', value: h },
                { type: 'd12', role: 'fear', value: f }
            ]
        };
    } else if (type === 'CRITICAL') {
        const val = 12;
        payload = {
            system: 'daggerheart',
            isDuality: true,
            rollType: 'SPELLCAST',
            rollSource: 'Book of Illiat',
            rollLabel: 'Spellcast Roll',
            character: 'Baelor el Radiante',
            outcome: 'CRITICAL',
            outcomeLabel: 'CRITICAL SUCCESS',
            hopeValue: val,
            fearValue: val,
            modifier: 2,
            total: val + val + 2,
            dice: [
                { type: 'd12', role: 'hope', value: val },
                { type: 'd12', role: 'fear', value: val }
            ]
        };
    } else if (type === 'DAMAGE') {
        payload = {
            system: 'daggerheart',
            isDuality: false,
            rollType: 'DAMAGE',
            rollSource: 'Scepter',
            rollLabel: 'Damage Roll',
            character: 'Tegan Sapphire',
            outcome: 'DAMAGE',
            outcomeLabel: '',
            hopeValue: null,
            fearValue: null,
            modifier: 0,
            total: 6,
            dice: [
                { type: 'd6', role: 'damage', value: 6 }
            ]
        };
    } else if (type === 'D4') {
        payload = {
            system: 'daggerheart',
            isDuality: false,
            rollType: 'FEATURE',
            rollSource: 'Heart of a Poet',
            rollLabel: 'Feature Roll',
            character: 'Tegan Sapphire',
            outcome: 'FEATURE',
            outcomeLabel: '',
            hopeValue: null,
            fearValue: null,
            modifier: 0,
            total: 4,
            dice: [
                { type: 'd4', role: 'standard', value: 4 }
            ]
        };
    } else {
        payload = {
            system: 'daggerheart',
            isDuality: false,
            rollType: 'RALLY',
            rollSource: 'Bard',
            rollLabel: 'Rally Die',
            character: 'Tegan Sapphire',
            outcome: 'RALLY',
            outcomeLabel: '',
            hopeValue: null,
            fearValue: null,
            modifier: 0,
            total: 5,
            dice: [
                { type: 'd6', role: 'rally', value: 5 }
            ]
        };
    }

    renderRollPayload(payload);
}

window.addEventListener('DOMContentLoaded', init);
