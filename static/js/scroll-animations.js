/* ============================================================
   BOEVAUTO — премиальный плавный скролл (Lenis) и скролл-анимации
   (GSAP + ScrollTrigger). Библиотеки подключаются по CDN
   в templates/index.html (блок «Скролл-анимации»).

   Публичное API: window.BoevAutoMotion
     .lock() / .unlock()  — остановить / возобновить прокрутку
                            (мобильное меню, модальные окна)
     .scrollTo('#id')     — плавно прокрутить к секции
     .lenis               — экземпляр Lenis (или null)
     .handlesReveal       — true, если появлением блоков управляет GSAP

   Любой оверлей (меню, модалка) с атрибутом data-scroll-lock
   автоматически блокирует прокрутку, пока у него нет класса hidden.
   ============================================================ */
(function () {
    'use strict';

    var docEl = document.documentElement;
    var gsap = typeof window.gsap !== 'undefined' ? window.gsap : null;
    var ScrollTrigger = typeof window.ScrollTrigger !== 'undefined' ? window.ScrollTrigger : null;
    var hasGsap = !!(gsap && ScrollTrigger);
    var hasLenis = typeof window.Lenis === 'function';
    var reduceMotion = !!(window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);

    // Слабые устройства / экономия трафика: оставляем лёгкие появления,
    // но отключаем тяжёлые эффекты (3D-наклон, scrub-параллакс).
    var lowPower = false;
    (function () {
        var nav = window.navigator || {};
        if (typeof nav.hardwareConcurrency === 'number' && nav.hardwareConcurrency > 0 && nav.hardwareConcurrency <= 2) lowPower = true;
        if (typeof nav.deviceMemory === 'number' && nav.deviceMemory > 0 && nav.deviceMemory <= 2) lowPower = true;
        if (nav.connection && nav.connection.saveData) lowPower = true;
    })();

    var api = {
        lenis: null,
        handlesReveal: false,
        // Флаги для сторонних модулей (например, 3D-сцены в static/js/car-3d.js):
        // слабое устройство / включённый режим экономии движения
        lowPower: lowPower,
        reduceMotion: reduceMotion,
        lock: function () { if (api.lenis) api.lenis.stop(); },
        unlock: function () { if (api.lenis) api.lenis.start(); },
        scrollTo: function (hash) { scrollToHash(hash); },
        // Пересчитать позиции триггеров после изменения раскладки
        refresh: function () {
            if (hasGsap && !reduceMotion && api.handlesReveal) ScrollTrigger.refresh();
        }
    };
    window.BoevAutoMotion = api;

    /* ============================================================
       ПЛАВНЫЙ СКРОЛЛ (LENIS)
       ============================================================ */
    function easeOutExpo(t) {
        return t === 1 ? 1 : 1 - Math.pow(2, -10 * t);
    }

    function headerOffset() {
        var header = document.querySelector('.site-header');
        if (!header) return 72;
        return header.getBoundingClientRect().height || 72;
    }

    // Отступ остановки секции: scroll-margin-top (у категорий услуг)
    // либо высота шапки + небольшой запас.
    function targetOffset(el) {
        var margin = parseFloat(window.getComputedStyle(el).scrollMarginTop);
        if (margin && margin > 0) return margin;
        return headerOffset() + 8;
    }

    function scrollToHash(hash) {
        if (!hash || hash.charAt(0) !== '#' || hash.length < 2) return;
        var id = hash.slice(1);
        var target = document.getElementById(id);
        if (!target) return;

        var toTop = id === 'hero' || id === 'top';
        var lenis = api.lenis;

        if (!lenis) {
            var top = toTop ? 0 : target.getBoundingClientRect().top + (window.pageYOffset || window.scrollY || 0) - targetOffset(target);
            if (reduceMotion || !('scrollBehavior' in docEl.style)) {
                window.scrollTo(0, top);
            } else {
                window.scrollTo({ top: top, behavior: 'smooth' });
            }
            return;
        }

        if (lenis.isStopped) lenis.start();
        if (toTop) {
            lenis.scrollTo(0, { duration: 1.1, easing: easeOutExpo });
        } else {
            lenis.scrollTo(target, { offset: -targetOffset(target), duration: 1.2, easing: easeOutExpo });
        }
    }

    function initLenis() {
        if (!hasLenis || reduceMotion) return;

        var lenis = new window.Lenis({
            lerp: 0.09,                 // мягкое «инерционное» колесо мыши
            smoothWheel: true,
            wheelMultiplier: 1,
            touchMultiplier: 1.6,
            gestureOrientation: 'vertical',
            autoRaf: false,             // кадры крутим сами (через gsap.ticker)
            anchors: false,             // якоря обрабатываем ниже, с учётом шапки
            respectReducedMotion: true
        });
        api.lenis = lenis;
        // Класс-маркер: по нему CSS отключает встроенный smooth-скролл
        docEl.classList.add('has-lenis');

        if (hasGsap) {
            lenis.on('scroll', ScrollTrigger.update);
            gsap.ticker.add(function (time) { lenis.raf(time * 1000); });
            gsap.ticker.lagSmoothing(0);
        } else {
            // GSAP недоступен — крутим Lenis обычным requestAnimationFrame
            var raf = function (time) {
                lenis.raf(time);
                window.requestAnimationFrame(raf);
            };
            window.requestAnimationFrame(raf);
        }

        // Если страница открыта сразу с якорем — встаём на место без анимации
        if (window.location.hash && window.location.hash.length > 1) {
            var initial = document.getElementById(window.location.hash.slice(1));
            if (initial) {
                lenis.scrollTo(initial, { offset: -targetOffset(initial), immediate: true });
            }
        }
    }

    // Плавная прокрутка по всем внутренним якорям (#services, #cat-…, #booking…)
    function initAnchorLinks() {
        document.addEventListener('click', function (event) {
            if (event.defaultPrevented || event.button !== 0) return;
            if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;

            var node = event.target;
            var link = node && node.closest ? node.closest('a[href^="#"]') : null;
            if (!link) return;

            var href = link.getAttribute('href');
            if (!href || href === '#' || href.charAt(0) !== '#') return;
            if (!document.getElementById(href.slice(1))) return;

            event.preventDefault();
            scrollToHash(href);
            if (window.history && window.history.pushState) {
                window.history.pushState(null, '', href);
            }
        });
    }

    // Блокировка прокрутки, пока открыт оверлей с data-scroll-lock
    // (мобильное меню и любые будущие модальные окна)
    function initScrollLocks() {
        if (!window.MutationObserver) return;
        var overlays = document.querySelectorAll('[data-scroll-lock]');
        Array.prototype.forEach.call(overlays, function (overlay) {
            var sync = function () {
                if (overlay.classList.contains('hidden')) api.unlock();
                else api.lock();
            };
            new window.MutationObserver(sync).observe(overlay, {
                attributes: true,
                attributeFilter: ['class', 'hidden']
            });
        });
    }

    /* ============================================================
       СКРОЛЛ-АНИМАЦИИ (GSAP + SCROLLTRIGGER)
       Анимируем только transform/opacity — раскладка не меняется,
       поэтому калькулятор, «липкая» сумма и формы работают как раньше.
       ============================================================ */

    // Первый экран: бейдж, логотип, заголовок, адрес и кнопки
    // поочерёдно плавно выезжают вверх
    function initHero() {
        var hero = document.getElementById('hero');
        if (!hero) return;

        var content = hero.querySelector('.hero-content') || hero.querySelector('.max-w-3xl');
        var items = content ? Array.prototype.slice.call(content.children) : [];

        // На время появления снимаем CSS-переходы (transition) с кнопок
        // и ссылок — иначе они сглаживают покадровую анимацию GSAP
        var unlock = function (list) {
            window.requestAnimationFrame(function () {
                list.forEach(function (el) { el.classList.remove('is-revealing'); });
            });
        };

        if (items.length) {
            items.forEach(function (el) { el.classList.add('is-revealing'); });
            gsap.from(items, {
                y: 60,
                opacity: 0,
                duration: 1.05,
                ease: 'power3.out',
                stagger: 0.11,
                delay: 0.15,
                clearProps: 'transform,opacity',
                onComplete: function () { unlock(items); }
            });
        }

        var hint = hero.querySelector('.hero-scroll-hint');
        if (hint) {
            hint.classList.add('is-revealing');
            gsap.from(hint, {
                opacity: 0, y: 18, duration: 0.9, ease: 'power2.out', delay: 0.85,
                clearProps: 'transform,opacity',
                onComplete: function () { unlock([hint]); }
            });
        }

        if (lowPower) return;

        // Параллакс фонового баннера: масштаб + мягкое смещение при прокрутке.
        // Запас масштаба (1.12 → 1.2) не даёт оголить края изображения.
        var bg = hero.querySelector('.hero-bg-img');
        if (bg) {
            gsap.set(bg, { scale: 1.12, yPercent: -4, transformOrigin: 'center center' });
            gsap.to(bg, {
                yPercent: 4,
                scale: 1.2,
                ease: 'none',
                scrollTrigger: {
                    trigger: hero,
                    start: 'top top',
                    end: 'bottom top',
                    scrub: true,
                    invalidateOnRefresh: true
                }
            });
        }

        // Лёгкое «отставание» и растворение контента первого экрана
        if (content) {
            gsap.to(content, {
                y: -70,
                opacity: 0.35,
                ease: 'none',
                scrollTrigger: {
                    trigger: hero,
                    start: 'top top',
                    end: 'bottom top',
                    scrub: true,
                    invalidateOnRefresh: true
                }
            });
        }
    }

    // Заголовки секций (кикер + h2 + подзаголовок) — поочерёдное появление
    function initSectionHeadings() {
        var heads = [];
        gsap.utils.toArray('.section-kicker').forEach(function (kicker) {
            var head = kicker.closest ? kicker.closest('.text-center') : null;
            if (!head) return;
            if (head.closest('.reveal')) return;  // блок уже анимируется целиком
            if (heads.indexOf(head) !== -1) return;
            heads.push(head);
        });

        heads.forEach(function (head) {
            var items = Array.prototype.slice.call(head.children);
            if (!items.length) return;
            gsap.set(items, { opacity: 0, y: 28 });
            ScrollTrigger.create({
                trigger: head,
                start: 'top 88%',
                once: true,
                onEnter: function () {
                    gsap.to(items, {
                        opacity: 1, y: 0, duration: 0.85, ease: 'power3.out', stagger: 0.1,
                        clearProps: 'transform,opacity'
                    });
                }
            });
        });
    }

    // Карточки и блоки с классом .reveal — мягкий подъём с задержкой (stagger)
    function initReveals() {
        var els = gsap.utils.toArray('.reveal');
        if (!els.length) return;

        els.forEach(function (el) {
            el.classList.add('is-revealing');
            gsap.set(el, { opacity: 0, y: 36 });
        });

        // После появления убираем инлайн-стили: CSS-переходы .reveal
        // снова работают штатно (hover-подъём карточек и т.п.)
        var finish = function (el) {
            // is-visible возвращает штатные CSS-стили .reveal — после clearProps
            // элемент остаётся видимым (а не падает обратно в opacity: 0)
            el.classList.add('is-visible');
            if (el.classList.contains('tilt-enabled')) {
                // у карточек с 3D-наклоном трансформом управляет GSAP —
                // чистим только прозрачность, перспективу не трогаем
                gsap.set(el, { clearProps: 'opacity' });
            } else {
                gsap.set(el, { clearProps: 'transform,opacity' });
            }
            window.requestAnimationFrame(function () { el.classList.remove('is-revealing'); });
        };

        ScrollTrigger.batch(els, {
            interval: 0.1,
            batchMax: 5,
            start: 'top 88%',
            once: true,
            onEnter: function (batch) {
                gsap.to(batch, {
                    opacity: 1, y: 0, duration: 0.9, ease: 'power3.out', stagger: 0.12, overwrite: true
                });
                gsap.delayedCall(0.9 + 0.12 * Math.max(batch.length - 1, 0) + 0.05, function () {
                    batch.forEach(finish);
                });
            }
        });
    }

    // Анимированные счётчики: число «набегает» при попадании в экран.
    // В разметке уже стоит итоговое значение — если скрипт не загрузится,
    // посетитель всё равно увидит корректные цифры.
    function initCounters() {
        gsap.utils.toArray('[data-counter]').forEach(function (el) {
            var to = parseFloat(el.getAttribute('data-count-to'));
            if (isNaN(to)) return;
            var decimals = parseInt(el.getAttribute('data-count-decimals') || '0', 10) || 0;
            var prefix = el.getAttribute('data-count-prefix') || '';
            var suffix = el.getAttribute('data-count-suffix') || '';

            var format = function (value) {
                var out = decimals > 0 ? value.toFixed(decimals) : String(Math.round(value));
                if (decimals === 0 && out.length > 3) {
                    out = out.replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
                }
                return prefix + out + suffix;
            };

            var state = { value: 0 };
            el.textContent = format(0);

            ScrollTrigger.create({
                trigger: el,
                start: 'top 92%',
                once: true,
                onEnter: function () {
                    gsap.to(state, {
                        value: to,
                        duration: 1.9,
                        ease: 'power2.out',
                        onUpdate: function () { el.textContent = format(state.value); },
                        onComplete: function () { el.textContent = format(to); }
                    });
                }
            });
        });
    }

    // 3D-наклон карточек за курсором (только устройства с мышью/трекпадом)
    function initTilt() {
        if (lowPower) return;
        if (!(window.matchMedia && window.matchMedia('(hover: hover) and (pointer: fine)').matches)) return;

        var cards = gsap.utils.toArray('[data-tilt]');
        if (!cards.length) return;

        // Силу наклона можно задать в разметке: data-tilt="3"
        var DEFAULT_TILT = 6; // градусов в каждую сторону

        cards.forEach(function (card) {
            var maxTilt = parseFloat(card.getAttribute('data-tilt')) || DEFAULT_TILT;
            card.classList.add('tilt-enabled');
            gsap.set(card, {
                transformPerspective: 900,
                transformOrigin: 'center center',
                rotationX: 0,
                rotationY: 0,
                z: 0
            });

            var rotateX = gsap.quickTo(card, 'rotationX', { duration: 0.5, ease: 'power3.out' });
            var rotateY = gsap.quickTo(card, 'rotationY', { duration: 0.5, ease: 'power3.out' });
            var depth = gsap.quickTo(card, 'z', { duration: 0.45, ease: 'power3.out' });
            var hovering = false;

            card.addEventListener('pointerenter', function (event) {
                if (event.pointerType === 'touch') return;
                hovering = true;
                depth(22); // карточка чуть «приподнимается» к зрителю
            });

            card.addEventListener('pointermove', function (event) {
                if (!hovering || event.pointerType === 'touch') return;
                var rect = card.getBoundingClientRect();
                if (!rect.width || !rect.height) return;
                var relX = (event.clientX - rect.left) / rect.width - 0.5;
                var relY = (event.clientY - rect.top) / rect.height - 0.5;
                rotateY(relX * maxTilt * 2);
                rotateX(-relY * maxTilt * 2);
            });

            var reset = function () {
                if (!hovering) return;
                hovering = false;
                rotateX(0);
                rotateY(0);
                depth(0);
            };
            card.addEventListener('pointerleave', reset);
            card.addEventListener('pointercancel', reset);
        });
    }

    // Пересчёт триггеров, когда раскладка меняется по ходу работы:
    // например, в калькуляторе отметили услуги — панель выросла и всё,
    // что ниже, сдвинулось вниз
    function initAutoRefresh() {
        if (!window.ResizeObserver) return;
        var timer = null;
        var schedule = function () {
            if (timer) window.clearTimeout(timer);
            timer = window.setTimeout(function () { api.refresh(); }, 180);
        };
        var calc = document.getElementById('calculator');
        if (calc) new window.ResizeObserver(schedule).observe(calc);
    }

    /* ============================================================
       ЗАПУСК
       ============================================================ */
    function init() {
        initLenis();
        initAnchorLinks();
        initScrollLocks();

        if (hasGsap && !reduceMotion) {
            gsap.registerPlugin(ScrollTrigger);
            // Скачки адресной строки на мобильных не должны пересчитывать триггеры
            ScrollTrigger.config({ ignoreMobileResize: true });

            // Маркер активных анимаций (удобно для отладки и CSS-хуков)
            docEl.classList.add('motion-ready');
            api.handlesReveal = true;

            initHero();
            initSectionHeadings();
            initReveals();
            initCounters();
            initTilt();
            initAutoRefresh();

            // После загрузки картинок и шрифтов пересчитываем позиции триггеров
            window.addEventListener('load', function () { ScrollTrigger.refresh(); });
            if (document.fonts && document.fonts.ready && document.fonts.ready.then) {
                document.fonts.ready.then(function () { ScrollTrigger.refresh(); });
            }
        }

        // Снимаем «предстартовое» сокрытие контента первого экрана:
        // если GSAP загрузился, элементы уже держит инлайн-стиль from-твина,
        // если нет — контент просто становится видимым.
        docEl.classList.remove('anim-pending');
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
