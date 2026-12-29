/* ============================================================
   BOEVAUTO — студийная 3D-модель автомобиля (Three.js + GLTFLoader + DRACOLoader)
   Прозрачный <canvas id="service3dCanvas"> в блоке «О сервисе».

   Что происходит:
   • Three.js, GLTFLoader, DRACOLoader и модель грузятся в фоне (динамический
     import() по import-карте из templates/index.html): старт — как только
     3D-блок оказывается в 2500px от экрана (IntersectionObserver,
     rootMargin), но не позже чем через 1 секунду после открытия страницы,
     даже если пользователь ещё не долистал до блока «О сервисе». Кадры при
     этом не рисуются, пока блок вне экрана (см. syncRunning).
   • Студийная модель /static/models/car.glb сжата Draco
     (KHR_draco_mesh_compression: ~2 МБ вместо ~10 МБ). Геометрию декодируют
     web-worker'ы DRACOLoader'а, сам декодер (draco_wasm_wrapper.js +
     draco_decoder.wasm) берётся с того же unpkg-CDN, что и Three.js, — см.
     DRACO_DECODER_PATH. Модель (Porsche 911 (930) Turbo by Lionsharp
     Studios, CC BY) автоматически центрируется, ставится колёсами на
     «подиум» (y = 0) и вписывается в кадр под текущий размер сцены — на
     любом экране и при любом повороте.
   • Прокрутка (GSAP ScrollTrigger, scrub: 0.6): автомобиль плавно
     разворачивается на подиуме — три четверти спереди → профиль.
   • Курсор (мышь / трекпад): мягкий наклон камеры (параллакс).
   • Свет: золотой ключевой (#eab308), циановый контровой (#38bdf8),
     нейтральный заполняющий + студийное окружение (PMREM) для
     отражений на кузове, стёклах и дисках. Мягкая контактная тень
     под автомобилем — запечённый радиальный градиент на плоскости.
   • Оптимизация: тени реального времени отключены, pixel ratio ≤ 1.5,
     рендер останавливается, когда блок вне экрана или вкладка скрыта.
     При prefers-reduced-motion / lowPower рисуется один статичный
     кадр, при saveData модель не скачивается вовсе (CSS-заглушка).
     Флаги lowPower / reduceMotion берём из window.BoevAutoMotion
     (static/js/scroll-animations.js).
   ============================================================ */

const MODEL_URL = './static/models/car.glb';

/* Папка Draco-декодера для сжатой модели (KHR_draco_mesh_compression):
   DRACOLoader подгружает из неё draco_wasm_wrapper.js и draco_decoder.wasm.
   Версия должна совпадать с версией Three.js в import-карте (0.169.0). */
const DRACO_DECODER_PATH = 'https://unpkg.com/three@0.169.0/examples/jsm/libs/draco/gltf/';

/* Фоновая предзагрузка: через сколько миллисекунд после открытия страницы
   начинать тянуть Three.js, GLTFLoader, DRACOLoader и модель, даже если
   3D-блок ещё далеко от экрана. */
const PRELOAD_DELAY = 1000;

/* И на каком расстоянии от границы экрана (px) стартовать загрузку сразу
   при прокрутке — с большим запасом, чтобы к подходу блока модель уже была. */
const PRELOAD_ROOT_MARGIN = '2500px 0px';

/* Длина автомобиля в единицах сцены (≈ длина реального купе): модель
   масштабируется так, чтобы её габаритная длина была равна этой величине,
   а ширина и высота — пропорционально. */
const CAR_LENGTH = 4.4;

const TAU = Math.PI * 2;

/* ---------- Окружение «студии» для отражений металла ----------
   Градиентная панорама на canvas → equirect-текстура → PMREM.
   Без окружения материалы с metalness 0.9 выглядят почти чёрными:
   им нечего отражать, кроме точечных источников. */
function createStudioEnvironment(THREE, renderer) {
    const width = 512;
    const height = 256;
    const source = document.createElement('canvas');
    source.width = width;
    source.height = height;
    const ctx = source.getContext('2d');
    if (!ctx) return null;

    // Фон студии: холодный «потолок» → тёплая полоса софтбоксов → тёмный пол.
    // Металл почти не имеет диффузной составляющей, поэтому яркость кузова
    // целиком определяется этим градиентом.
    const base = ctx.createLinearGradient(0, 0, 0, height);
    base.addColorStop(0, '#2a3242');
    base.addColorStop(0.40, '#53452a');
    base.addColorStop(0.58, '#1d212b');
    base.addColorStop(1, '#0a0c10');
    ctx.fillStyle = base;
    ctx.fillRect(0, 0, width, height);

    // Мягкие световые пятна: золотое ключевое, холодное (циан) контровое, тёплый отскок
    const glow = function (x, y, radius, inner) {
        const gradient = ctx.createRadialGradient(x, y, 0, x, y, radius);
        gradient.addColorStop(0, inner);
        gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
        ctx.fillStyle = gradient;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, TAU);
        ctx.fill();
    };
    glow(110, 70, 150, 'rgba(234, 179, 8, 0.95)');
    glow(110, 70, 58, 'rgba(255, 236, 170, 1)');
    glow(392, 58, 120, 'rgba(56, 189, 248, 0.72)');
    glow(392, 58, 42, 'rgba(186, 230, 253, 1)');
    glow(280, 232, 150, 'rgba(212, 175, 55, 0.32)');
    glow(505, 150, 90, 'rgba(56, 189, 248, 0.5)');

    // Горизонтальные «софтбоксы» — вытянутые тёплые блики на металле
    const strip = function (y, h, alpha) {
        const gradient = ctx.createLinearGradient(0, 0, width, 0);
        gradient.addColorStop(0, 'rgba(255, 240, 200, 0)');
        gradient.addColorStop(0.5, 'rgba(255, 240, 200, ' + alpha + ')');
        gradient.addColorStop(1, 'rgba(255, 240, 200, 0)');
        ctx.fillStyle = gradient;
        ctx.fillRect(0, y, width, h);
    };
    strip(16, 14, 0.6);
    strip(40, 5, 0.42);
    strip(186, 9, 0.16);

    // Холодный вертикальный «софтбокс» справа — второй, стальной блик на фасках
    const stripCold = function (x, w, alpha) {
        const gradient = ctx.createLinearGradient(0, 0, 0, height);
        gradient.addColorStop(0, 'rgba(56, 189, 248, 0)');
        gradient.addColorStop(0.45, 'rgba(56, 189, 248, ' + alpha + ')');
        gradient.addColorStop(1, 'rgba(56, 189, 248, 0)');
        ctx.fillStyle = gradient;
        ctx.fillRect(x, 0, w, height);
    };
    stripCold(372, 26, 0.4);
    stripCold(416, 8, 0.5);

    const texture = new THREE.CanvasTexture(source);
    texture.mapping = THREE.EquirectangularReflectionMapping;
    texture.colorSpace = THREE.SRGBColorSpace;

    const pmrem = new THREE.PMREMGenerator(renderer);
    let envTexture = null;
    try {
        const target = pmrem.fromEquirectangular(texture);
        envTexture = target ? target.texture : null;
        if (envTexture) texture.dispose();
    } catch (error) {
        envTexture = texture;
    }
    pmrem.dispose();
    return envTexture;
}

/* ---------- Мягкая контактная тень под автомобилем ----------
   Радиальный градиент на canvas → текстура для плоскости под колёсами.
   Плоскость растягивается по габаритам авто и поворачивается вместе
   с ним, поэтому тень всегда «лежит» под кузовом. */
function createContactShadowTexture(THREE) {
    const size = 256;
    const source = document.createElement('canvas');
    source.width = size;
    source.height = size;
    const ctx = source.getContext('2d');
    if (!ctx) return null;

    const gradient = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    gradient.addColorStop(0, 'rgba(0, 0, 0, 0.68)');
    gradient.addColorStop(0.38, 'rgba(0, 0, 0, 0.44)');
    gradient.addColorStop(0.68, 'rgba(0, 0, 0, 0.16)');
    gradient.addColorStop(1, 'rgba(0, 0, 0, 0)');
    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);

    return new THREE.CanvasTexture(source);
}

(function () {
    'use strict';

    const panel = document.querySelector('[data-service-3d]');
    const canvas = document.getElementById('service3dCanvas');
    const stage = canvas ? canvas.parentElement : null;
    if (!panel || !canvas || !stage) return;

    const motionApi = window.BoevAutoMotion || {};
    const reduceMotion = motionApi.reduceMotion === true ||
        !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
    const lowPower = motionApi.lowPower === true;
    // Экономия трафика: библиотеки, Draco-декодер и модель весят несколько МБ —
    // не скачиваем их вовсе, показываем CSS-заглушку
    const saveData = !!(window.navigator && window.navigator.connection && window.navigator.connection.saveData);
    // Стоп-кадр вместо анимации: слабое устройство или экономия движения
    const stillMode = reduceMotion || lowPower;
    // Ракурс статичного кадра: три четверти спереди
    const STILL_PROGRESS = 0.4;

    let started = false;
    let lazyObserver = null;
    let preloadTimer = 0;

    /* Публичный мост: пересчитать позиции ScrollTrigger после изменения раскладки */
    window.BoevAuto3D = {
        refresh: function () {
            if (panel.classList.contains('is-3d-ready') && window.ScrollTrigger) {
                window.ScrollTrigger.refresh();
            }
        }
    };

    function fallback(error) {
        panel.classList.remove('is-3d-loading');
        panel.classList.add('is-3d-fallback');
        if (window.console && window.console.warn) {
            window.console.warn('[service3d] 3D-модель недоступна, показана статичная графика:', error);
        }
    }

    if (saveData) {
        // Экономим трафик: библиотеки и модель не загружаем вовсе
        fallback('saveData');
        return;
    }

    function requestInit() {
        if (started) return;
        started = true;
        if (preloadTimer) {
            window.clearTimeout(preloadTimer);
            preloadTimer = 0;
        }
        if (lazyObserver) {
            lazyObserver.disconnect();
            lazyObserver = null;
        }
        panel.classList.add('is-3d-loading');
        // Three.js, GLTFLoader и DRACOLoader грузим динамическим import() в
        // фоне — при приближении блока к экрану или по таймеру предзагрузки
        // (bare-спецификаторы 'three' и 'three/addons/...' разрешает
        // import map из templates/index.html)
        Promise.all([
            import('three'),
            import('three/addons/loaders/GLTFLoader.js'),
            import('three/addons/loaders/DRACOLoader.js')
        ])
            .then(function (modules) {
                try {
                    initScene(modules[0], modules[1].GLTFLoader, modules[2].DRACOLoader);
                } catch (error) {
                    fallback(error);
                }
            })
            .catch(fallback);
    }

    // Ранний старт загрузки по прокрутке: как только блок ближе PRELOAD_ROOT_MARGIN
    if ('IntersectionObserver' in window) {
        lazyObserver = new IntersectionObserver(function (entries) {
            for (let i = 0; i < entries.length; i++) {
                if (entries[i].isIntersecting) { requestInit(); break; }
            }
        }, { rootMargin: PRELOAD_ROOT_MARGIN });
        lazyObserver.observe(panel);
    } else {
        requestInit();
    }

    // Фоновая предзагрузка без ожидания прокрутки: через 1 секунду после
    // открытия страницы начинаем скачивать Three.js, GLTFLoader, DRACOLoader
    // и модель, чтобы к моменту подхода блока «О сервисе» всё уже было в памяти.
    function schedulePreload() {
        if (started || preloadTimer) return;
        preloadTimer = window.setTimeout(function () {
            preloadTimer = 0;
            requestInit();
        }, PRELOAD_DELAY);
    }

    // Модуль исполняется уже после разбора DOM, поэтому таймер стартует почти
    // сразу после открытия страницы и не ждёт события load (на медленном
    // мобильном интернете его можно ждать долго из-за картинок и шрифтов).
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', schedulePreload, { once: true });
    } else {
        schedulePreload();
    }

    /* ========================================================
       СЦЕНА
       ======================================================== */
    function initScene(THREE, GLTFLoader, DRACOLoader) {
        const renderer = new THREE.WebGLRenderer({
            canvas: canvas,
            alpha: true,
            antialias: !lowPower,
            powerPreference: 'high-performance'
        });
        renderer.setClearColor(0x000000, 0);
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.1;
        // Тени реального времени не нужны: под автомобилем — мягкая
        // «запечённая» контактная тень (плоскость с радиальным градиентом)
        renderer.shadowMap.enabled = false;

        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(32, 1, 0.1, 100);

        // Отражения на кузове, стёклах и дисках: студийная панорама → PMREM
        const environment = createStudioEnvironment(THREE, renderer);
        if (environment) scene.environment = environment;
        if (typeof scene.environmentIntensity === 'number') scene.environmentIntensity = 1.1;

        // Свет студии: золотой ключевой, циановый контровой, нейтральный заполняющий
        scene.add(new THREE.AmbientLight(0x2b303c, 0.8));

        const keyLight = new THREE.DirectionalLight(0xeab308, 2.4);
        keyLight.position.set(4.6, 4.4, 3.8);
        scene.add(keyLight);

        const rimLight = new THREE.DirectionalLight(0x38bdf8, 2.0);
        rimLight.position.set(-4.8, 2.4, -4.4);
        scene.add(rimLight);

        const fillLight = new THREE.DirectionalLight(0xffffff, 0.9);
        fillLight.position.set(-2.6, 5.2, 5.6);
        scene.add(fillLight);

        // carRig — «подиум»: на нём лежит тень и поворачивается автомобиль
        const carRig = new THREE.Group();
        scene.add(carRig);

        // car — нормализованная модель: центр X/Z в нуле, колёса на y = 0
        const car = new THREE.Group();
        carRig.add(car);

        const state = {
            progress: stillMode ? STILL_PROGRESS : 0,
            visible: false,
            running: false,
            ready: false,
            frame: 0,
            last: 0
        };
        const parallax = { x: 0, y: 0, tx: 0, ty: 0 };

        // Габариты нормализованного автомобиля (уточняются после загрузки модели)
        let carLength = CAR_LENGTH;
        let carWidth = 2.0;
        let carHeight = 1.6;

        // Ракурсы камеры
        const BASE_AZIMUTH = 0.62;     // три четверти спереди
        const BASE_ELEVATION = 0.16;   // чуть сверху — видно крышу и капот
        const YAW_START = -0.45;       // нос развёрнут к зрителю
        const YAW_END = 0.62;          // при прокрутке — профиль

        const _target = new THREE.Vector3();
        const _dir = new THREE.Vector3();
        const _forward = new THREE.Vector3();
        const _right = new THREE.Vector3();
        const _up = new THREE.Vector3();
        const _rel = new THREE.Vector3();
        const WORLD_UP = new THREE.Vector3(0, 1, 0);

        // Материалы модели: чуть усиливаем отражения студии на «мокрых»
        // покрытиях, чтобы кузов, стёкла и диски читались объёмно
        const ENV_BOOST = {
            paint: 1.35,
            coat: 1.2,
            glass: 1.45,
            '930_chromes': 1.3,
            '930_rim': 1.25,
            '930_lights': 1.2
        };

        /* ---------- Загрузка и подготовка студийной модели ---------- */
        function onModelLoaded(gltf) {
            const model = gltf.scene;

            /* 1. Материалы и удаление подложки Sketchfab: плоский квад
                  с запечённой тенью (материал material_0) лежит под
                  автомобилем — он бы спорил с нашей контактной тенью. */
            const groundParts = [];
            model.traverse(function (object) {
                if (!object.isMesh) return;
                const materials = Array.isArray(object.material) ? object.material : [object.material];
                let isGround = false;

                for (let i = 0; i < materials.length; i++) {
                    const material = materials[i];
                    if (!material) continue;
                    if (material.name === 'material_0') {
                        isGround = true;
                        continue;
                    }
                    // «Хрустальные» линзы фар в модели сделаны через transmission:
                    // это лишний полный проход рендера сцены каждый кадр.
                    // Заменяем на обычное прозрачное стекло — визуально то же,
                    // а кадровый бюджет заметно легче.
                    if (typeof material.transmission === 'number' && material.transmission > 0) {
                        material.transmission = 0;
                        material.transparent = true;
                        material.opacity = Math.min(material.opacity, 0.32);
                        material.depthWrite = false;
                        material.needsUpdate = true;
                    }
                    if (typeof material.envMapIntensity === 'number') {
                        material.envMapIntensity = ENV_BOOST[material.name] || 1.05;
                    }
                }

                if (isGround) {
                    groundParts.push(object);
                    return;
                }
                object.castShadow = false;
                object.receiveShadow = false;
            });

            groundParts.forEach(function (part) {
                if (part.parent) part.parent.remove(part);
                if (part.geometry) part.geometry.dispose();
            });

            /* 2. Ориентация: длинная горизонтальная ось модели → ось X (нос в +X) */
            model.updateMatrixWorld(true);
            const box = new THREE.Box3().setFromObject(model);
            const size = box.getSize(new THREE.Vector3());
            if (size.z > size.x) model.rotation.y = Math.PI / 2;

            car.add(model);
            car.updateMatrixWorld(true);

            /* 3. Масштаб: длина автомобиля = CAR_LENGTH */
            box.setFromObject(car);
            box.getSize(size);
            const scale = CAR_LENGTH / Math.max(size.x, 0.001);
            model.scale.multiplyScalar(scale);
            car.updateMatrixWorld(true);

            /* 4. Центрирование по X/Z и установка колёс на y = 0 (подиум) */
            box.setFromObject(car);
            const center = box.getCenter(new THREE.Vector3());
            model.position.x -= center.x;
            model.position.z -= center.z;
            model.position.y -= box.min.y;
            car.updateMatrixWorld(true);

            box.setFromObject(car);
            box.getSize(size);
            carLength = size.x;
            carWidth = size.z;
            carHeight = size.y;

            /* 5. Мягкая контактная тень: эллипс-градиент на плоскости.
                  Лежит на подиуме (y ≈ 0) и поворачивается вместе с машиной */
            const shadowTexture = createContactShadowTexture(THREE);
            if (shadowTexture) {
                const contactShadow = new THREE.Mesh(
                    new THREE.PlaneGeometry(1, 1),
                    new THREE.MeshBasicMaterial({
                        map: shadowTexture,
                        transparent: true,
                        opacity: 0.92,
                        depthWrite: false,
                        toneMapped: false
                    })
                );
                contactShadow.rotation.x = -Math.PI / 2;
                contactShadow.position.y = 0.004;
                // Градиент затухает к краю плоскости, поэтому пятно тени
                // делаем чуть шире габаритов и вытянутым вдоль кузова
                contactShadow.scale.set(carLength * 1.16, carWidth * 1.8, 1);
                contactShadow.renderOrder = 1;
                carRig.add(contactShadow);
            }

            /* Готово: показываем канвас и запускаем рендер, если блок на экране */
            state.ready = true;
            panel.classList.remove('is-3d-loading');
            panel.classList.add('is-3d-ready');
            draw(0);
            syncRunning();
        }

        /* ---------- Камера: ракурс, параллакс и вписывание в кадр ---------- */
        function updateCamera(dt) {
            // Плавное «догоняние» курсора
            const ease = dt > 0 ? Math.min(1, dt * 4.5) : 1;
            parallax.x += (parallax.tx - parallax.x) * ease;
            parallax.y += (parallax.ty - parallax.y) * ease;

            // Поворот автомобиля на подиуме: три четверти спереди → профиль
            const yaw = YAW_START + (YAW_END - YAW_START) * state.progress;
            carRig.rotation.y = yaw;

            _target.set(0, carHeight * 0.44, 0);

            const azimuth = BASE_AZIMUTH + parallax.x * 0.16;
            const elevation = BASE_ELEVATION + parallax.y * 0.09;
            _dir.set(
                Math.sin(azimuth) * Math.cos(elevation),
                Math.sin(elevation),
                Math.cos(azimuth) * Math.cos(elevation)
            ).normalize();

            // Базис камеры (forward — из камеры в цель)
            _forward.copy(_dir).multiplyScalar(-1);
            _right.crossVectors(_forward, WORLD_UP).normalize();
            _up.crossVectors(_right, _forward);

            const vHalf = (camera.fov * Math.PI / 180) / 2;
            const tanV = Math.tan(vHalf);
            const tanH = tanV * camera.aspect;

            // Габаритный бокс ПОВЁРНУТОГО автомобиля: для каждой точки Q
            // условие попадания в кадр |x| ≤ (z + d)·tanH, |y| ≤ (z + d)·tanV,
            // откуда минимальная дистанция камеры d до цели
            const cosYaw = Math.abs(Math.cos(yaw));
            const sinYaw = Math.abs(Math.sin(yaw));
            const halfX = carLength * 0.5 * cosYaw + carWidth * 0.5 * sinYaw;
            const halfZ = carLength * 0.5 * sinYaw + carWidth * 0.5 * cosYaw;

            let needed = 0;
            for (let i = 0; i < 8; i++) {
                _rel.set(
                    (i & 1) ? halfX : -halfX,
                    ((i & 2) ? carHeight : 0) - _target.y,
                    (i & 4) ? halfZ : -halfZ
                );
                const zCam = _rel.dot(_forward);
                const reqX = Math.abs(_rel.dot(_right)) / tanH - zCam;
                const reqY = Math.abs(_rel.dot(_up)) / tanV - zCam;
                if (reqX > needed) needed = reqX;
                if (reqY > needed) needed = reqY;
            }

            // 6% запаса по краям кадра — с учётом параллакс-наклона камеры
            const distance = Math.max(3.2, needed * 1.06);
            camera.position.copy(_target).addScaledVector(_dir, distance);
            camera.lookAt(_target);
        }

        /* ---------- Кадр ---------- */
        function draw(dt) {
            if (!state.ready) return;
            updateCamera(dt);
            renderer.render(scene, camera);
        }

        function frame(now) {
            if (!state.running) return;
            state.frame = window.requestAnimationFrame(frame);
            const last = state.last || now;
            const dt = Math.min(0.05, Math.max(0, (now - last) / 1000));
            state.last = now;
            draw(dt);
        }

        function startLoop() {
            if (state.running || stillMode) return;
            state.running = true;
            state.last = 0;
            state.frame = window.requestAnimationFrame(frame);
        }

        function stopLoop() {
            state.running = false;
            if (state.frame) window.cancelAnimationFrame(state.frame);
            state.frame = 0;
        }

        // Кадры крутим только пока блок на экране, вкладка активна и модель готова
        function syncRunning() {
            if (stillMode || !state.ready) {
                stopLoop();
                return;
            }
            if (state.visible && !document.hidden) startLoop();
            else stopLoop();
        }

        /* ---------- Размер сцены ---------- */
        function resize() {
            const width = stage.clientWidth || 1;
            const height = stage.clientHeight || 1;
            // Ограничиваем pixel ratio: 60 FPS важнее сверхплотных пикселей
            renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, lowPower ? 1 : 1.5));
            renderer.setSize(width, height, false);
            camera.aspect = width / height;
            camera.updateProjectionMatrix();
        }

        /* ---------- Прокрутка → поворот автомобиля (GSAP ScrollTrigger) ---------- */
        function initScroll() {
            const gsapApi = window.gsap;
            const triggerApi = window.ScrollTrigger;

            // Без GSAP (или в режиме стоп-кадра) — статичный ракурс три четверти
            if (stillMode || !gsapApi || !triggerApi) {
                state.progress = STILL_PROGRESS;
                return;
            }

            // Прогресс 0…1 «проезжает» вместе с блоком по экрану:
            // вошёл в кадр — три четверти спереди, ушёл вверх — профиль
            const proxy = { value: state.progress };
            gsapApi.to(proxy, {
                value: 1,
                ease: 'none',
                scrollTrigger: {
                    trigger: panel,
                    start: 'top 82%',
                    end: 'bottom 18%',
                    scrub: 0.6,
                    invalidateOnRefresh: true
                },
                onUpdate: function () {
                    state.progress = proxy.value;
                }
            });
        }

        /* ---------- Курсорный параллакс: мягкий наклон камеры (мышь / трекпад) ---------- */
        function initParallax() {
            if (stillMode) return;
            if (!(window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches)) return;

            window.addEventListener('pointermove', function (event) {
                const rect = stage.getBoundingClientRect();
                if (!rect.width || !rect.height) return;
                const relX = (event.clientX - rect.left) / rect.width - 0.5;
                const relY = (event.clientY - rect.top) / rect.height - 0.5;
                // Ограничиваем амплитуду: даже у края окна камера двигается мягко
                parallax.tx = Math.max(-1, Math.min(1, relX * 1.5));
                parallax.ty = Math.max(-1, Math.min(1, relY * 1.5));
            }, { passive: true });

            document.documentElement.addEventListener('pointerleave', function () {
                parallax.tx = 0;
                parallax.ty = 0;
            }, { passive: true });

            window.addEventListener('blur', function () {
                parallax.tx = 0;
                parallax.ty = 0;
            });
        }

        /* ========================================================
           ЗАПУСК СЦЕНЫ
           ======================================================== */
        resize();

        // Рендер только пока блок на экране (с небольшим запасом по краям)
        if ('IntersectionObserver' in window) {
            const renderObserver = new IntersectionObserver(function (entries) {
                for (let i = 0; i < entries.length; i++) {
                    state.visible = entries[i].isIntersecting;
                }
                syncRunning();
            }, { rootMargin: '120px 0px' });
            renderObserver.observe(panel);
        } else {
            state.visible = true;
        }

        document.addEventListener('visibilitychange', syncRunning);

        function refreshSize() {
            resize();
            if (state.ready && stillMode) draw(0);
        }

        window.addEventListener('resize', refreshSize);
        window.addEventListener('orientationchange', function () {
            window.setTimeout(refreshSize, 220);
        });
        // Блок меняет высоту вместе с раскладкой страницы — подстраиваем камеру
        if (window.ResizeObserver) {
            let resizeTimer = 0;
            new window.ResizeObserver(function () {
                if (resizeTimer) window.clearTimeout(resizeTimer);
                resizeTimer = window.setTimeout(refreshSize, 90);
            }).observe(stage);
        }

        initParallax();
        initScroll();

        // Модель грузится асинхронно; канвас проявится классом is-3d-ready,
        // когда появится первый отрисованный кадр (см. onModelLoaded)
        const dracoLoader = new DRACOLoader();
        dracoLoader.setDecoderPath(DRACO_DECODER_PATH);
        // Модель одна — двух воркеров достаточно, лишние не тратят память
        dracoLoader.setWorkerLimit(2);

        const loader = new GLTFLoader();
        loader.setDRACOLoader(dracoLoader);
        loader.load(
            MODEL_URL,
            function (gltf) {
                try {
                    onModelLoaded(gltf);
                } catch (error) {
                    fallback(error);
                } finally {
                    // Геометрия уже декодирована — освобождаем воркеры и WASM
                    dracoLoader.dispose();
                }
            },
            undefined,
            function (error) {
                dracoLoader.dispose();
                fallback(error);
            }
        );
    }
})();

