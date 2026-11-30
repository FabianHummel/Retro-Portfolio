import { onMount, onCleanup, type JSX, createEffect, splitProps } from 'solid-js';
import backgroundVsh from '@components/home/background.vsh?raw';
import backgroundFsh from '@components/home/background.fsh?raw';
import { createMousePosition } from '@solid-primitives/mouse';

async function fetchImage(url: string): Promise<ImageBitmap> {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`Failed to load image: ${url}`);
    const blob = await res.blob();
    return createImageBitmap(blob, {
        premultiplyAlpha: 'premultiply',
        colorSpaceConversion: 'default',
    });
}

export interface BackgroundProps extends JSX.HTMLAttributes<HTMLElement> {
    playlist: number[];
}

export default function Background(props: BackgroundProps) {
    // Strip images before spreading HTML attributes onto
    const [local, other] = splitProps(props, ["playlist"]);

    let canvas!: HTMLCanvasElement;

    const pos = createMousePosition(window, {
        touch: false,
        followTouch: false
    });

    const handleDeviceOrientation = (event: DeviceOrientationEvent) => {
        if (!canvas || event.gamma === null || event.beta === null) return;
        canvas.style.setProperty('--offset-x', `${event.gamma / 10.0}px`);
        canvas.style.setProperty('--offset-y', `${event.beta / 6.0}px`);
    };

    window.addEventListener('deviceorientation', handleDeviceOrientation);

    function sineSmoothstep(x: number) {
        if (x <= -1) return -1;
        if (x >= 1) return 1;
        return Math.sin((Math.PI / 2) * x);
    }

    const DEPTH_FACTOR = 5;

    createEffect(() => {
        if (!canvas) return;
        canvas.style.setProperty(
            '--offset-x',
            `${DEPTH_FACTOR * sineSmoothstep((pos.x / window.innerWidth) * 2 - 1)}px`
        );
        canvas.style.setProperty(
            '--offset-y',
            `${DEPTH_FACTOR * sineSmoothstep(((pos.y - window.scrollY) / window.innerHeight) * 2 - 1)}px`
        );
    });

    onMount(() => {
        const gl = canvas.getContext('webgl2', {
            alpha: true,
            premultipliedAlpha: true, // Matches browser compositor & premultiplied textures
            antialias: false,
            depth: false,
            stencil: false,
        });

        if (!gl) {
            console.error('WebGL 2 not supported');
            return;
        }

        let disposed = false;
        let rafId = 0;
        let imageWidth = 1;
        let imageHeight = 1;

        // --- 1. Compile & Link Shaders ---
        const compileShader = (type: number, source: string) => {
            const shader = gl.createShader(type)!;
            gl.shaderSource(shader, source);
            gl.compileShader(shader);
            if (!gl.getShaderParameter(shader, gl.COMPILE_STATUS)) {
                const info = gl.getShaderInfoLog(shader);
                gl.deleteShader(shader);
                throw new Error(`Shader compile error: ${info}`);
            }
            return shader;
        };

        const vs = compileShader(gl.VERTEX_SHADER, backgroundVsh);
        const fs = compileShader(gl.FRAGMENT_SHADER, backgroundFsh);

        const program = gl.createProgram()!;
        gl.attachShader(program, vs);
        gl.attachShader(program, fs);
        gl.linkProgram(program);

        if (!gl.getProgramParameter(program, gl.LINK_STATUS)) {
            throw new Error(`Program link error: ${gl.getProgramInfoLog(program)}`);
        }

        gl.useProgram(program);

        // --- 2. Bind Attribute 0 Full-Screen Triangle ---
        const vao = gl.createVertexArray();
        gl.bindVertexArray(vao);

        const vbo = gl.createBuffer();
        gl.bindBuffer(gl.ARRAY_BUFFER, vbo);
        gl.bufferData(
            gl.ARRAY_BUFFER,
            new Float32Array([-1, -1, 3, -1, -1, 3]),
            gl.STATIC_DRAW
        );
        gl.enableVertexAttribArray(0);
        gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0);

        const locs = {
            tex0: gl.getUniformLocation(program, 'u_tex0'),
            tex1: gl.getUniformLocation(program, 'u_tex1'),
            tex2: gl.getUniformLocation(program, 'u_tex2'),
            tex3: gl.getUniformLocation(program, 'u_tex3'),
            uvScale: gl.getUniformLocation(program, 'u_uvScale'),
            bgUVOffset: gl.getUniformLocation(program, 'u_bgUVOffset'),
            subjUVOffset: gl.getUniformLocation(program, 'u_subjUVOffset'),
            transitionTime: gl.getUniformLocation(program, 'u_transitionTime'),
            resolution: gl.getUniformLocation(program, 'u_resolution'),
            tileSize: gl.getUniformLocation(program, 'u_tileSize'),
        };

        gl.uniform1i(locs.tex0, 0);
        gl.uniform1i(locs.tex1, 1);
        gl.uniform1i(locs.tex2, 2);
        gl.uniform1i(locs.tex3, 3);

        // --- 3. Initialize 4 Textures ---
        const textures = [0, 1, 2, 3].map((unit) => {
            const tex = gl.createTexture()!;
            gl.activeTexture(gl.TEXTURE0 + unit);
            gl.bindTexture(gl.TEXTURE_2D, tex);
            gl.texImage2D(
                gl.TEXTURE_2D,
                0,
                gl.RGBA,
                1,
                1,
                0,
                gl.RGBA,
                gl.UNSIGNED_BYTE,
                new Uint8Array([0, 0, 0, 0])
            );
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAG_FILTER, gl.LINEAR);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE);
            gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE);
            return tex;
        });

        const uploadLayer = (unit: number, source: TexImageSource) => {
            gl.activeTexture(gl.TEXTURE0 + unit);
            gl.bindTexture(gl.TEXTURE_2D, textures[unit]);
            gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
        };

        // --- 4. Scene Pair Cache & Loader ---
        type ScenePair = { bg: ImageBitmap; subj: ImageBitmap };
        const pairCache = new Map<number, ScenePair>();
        const inFlight = new Map<number, Promise<ScenePair>>();

        const loadScenePair = async (id: number): Promise<ScenePair> => {
            const cached = pairCache.get(id);
            if (cached) return cached;

            let promise = inFlight.get(id);
            if (!promise) {
                promise = Promise.all([
                    fetchImage(`/img/home/backgrounds/${id}-background.webp`),
                    fetchImage(`/img/home/backgrounds/${id}-subject.webp`),
                ]).then(([bg, subj]) => {
                    const pair = { bg, subj };
                    pairCache.set(id, pair);
                    inFlight.delete(id);
                    return pair;
                });
                inFlight.set(id, promise);
            }
            return promise;
        };

        // --- 5. Safe ResizeObserver ---
        const maxViewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS) as Int32Array;

        const resizeObserver = new ResizeObserver((entries) => {
            const entry = entries[0];
            if (!entry) return;

            let width: number;
            let height: number;

            if (entry.devicePixelContentBoxSize?.[0]) {
                width = entry.devicePixelContentBoxSize[0].inlineSize;
                height = entry.devicePixelContentBoxSize[0].blockSize;
            } else {
                const dpr = window.devicePixelRatio || 1;
                width = Math.round(entry.contentRect.width * dpr);
                height = Math.round(entry.contentRect.height * dpr);
            }

            width = Math.min(width, maxViewport[0]);
            height = Math.min(height, maxViewport[1]);

            if (canvas.width !== width || canvas.height !== height) {
                canvas.width = width;
                canvas.height = height;
            }
        });

        try {
            resizeObserver.observe(canvas, { box: 'device-pixel-content-box' });
        } catch {
            resizeObserver.observe(canvas);
        }

        const parseCSSVar = (style: CSSStyleDeclaration, prop: string, fallback: number) => {
            const val = parseFloat(style.getPropertyValue(prop));
            return Number.isFinite(val) ? val : fallback;
        };

        // --- 6. Render Loop with Left-to-Right Playlist Cycling ---
        let startTime: number | null = null;
        let activeCycleIndex = 0;

        const advanceToCycle = (cycleIndex: number) => {
            const currId = local.playlist[cycleIndex % local.playlist.length];
            const nextId = local.playlist[(cycleIndex + 1) % local.playlist.length];

            const cachedCurr = pairCache.get(currId);
            if (cachedCurr) {
                imageWidth = cachedCurr.bg.width;
                imageHeight = cachedCurr.bg.height;
                uploadLayer(0, cachedCurr.bg);
                uploadLayer(1, cachedCurr.subj);
            } else {
                loadScenePair(currId).then((currPair) => {
                    if (disposed || cycleIndex !== activeCycleIndex) return;
                    imageWidth = currPair.bg.width;
                    imageHeight = currPair.bg.height;
                    uploadLayer(0, currPair.bg);
                    uploadLayer(1, currPair.subj);
                });
            }

            const cachedNext = pairCache.get(nextId);
            if (cachedNext) {
                uploadLayer(2, cachedNext.bg);
                uploadLayer(3, cachedNext.subj);
            } else {
                loadScenePair(nextId).then((nextPair) => {
                    if (disposed || cycleIndex !== activeCycleIndex) return;
                    uploadLayer(2, nextPair.bg);
                    uploadLayer(3, nextPair.subj);
                });
            }
        };

        let isVisible = true;
        let isInViewport = true;
        let lastFrameTime: number | null = null;
        let elapsedSeconds = 0;

        const syncLoopState = () => {
            if (disposed) return;
            const shouldRun = isVisible && isInViewport;

            if (shouldRun && rafId === 0) {
                lastFrameTime = null; // Reset delta so paused time isn't counted
                rafId = requestAnimationFrame(renderFrame);
            } else if (!shouldRun && rafId !== 0) {
                cancelAnimationFrame(rafId);
                rafId = 0;
            }
        };

        const handleVisibilityChange = () => {
            isVisible = !document.hidden;
            syncLoopState();
        };
        document.addEventListener('visibilitychange', handleVisibilityChange);

        const intersectionObserver = new IntersectionObserver(
            (entries) => {
                isInViewport = entries[0]?.isIntersecting ?? true;
                syncLoopState();
            },
            { threshold: 0 }
        );
        intersectionObserver.observe(canvas);

        const renderFrame = (now: number) => {
            rafId = 0;
            if (disposed || !isVisible || !isInViewport) return;

            if (lastFrameTime !== null) {
                // Clamp delta to 0.1s to prevent any jump after tab/scroll resume
                elapsedSeconds += Math.min((now - lastFrameTime) / 1000, 0.1);
            }
            lastFrameTime = now;

            const cycleIndex = Math.floor(elapsedSeconds / 10);

            // When a 10s cycle finishes, promote Next -> Current and preload the upcoming pair
            if (cycleIndex !== activeCycleIndex) {
                activeCycleIndex = cycleIndex;
                advanceToCycle(cycleIndex);
            }

            const cycleSeconds = elapsedSeconds % 10;
            const transitionTime = cycleSeconds < 5 ? 0 : cycleSeconds - 5;
            const width = gl.drawingBufferWidth;
            const height = gl.drawingBufferHeight;
            if (width > 0 && height > 0) {
                const dpr = window.devicePixelRatio || 1;
                const style = window.getComputedStyle(canvas);
                const sizePercent = parseCSSVar(style, '--bg-size', 100);
                const bgX = parseCSSVar(style, '--bg-x', 50);
                const bgY = parseCSSVar(style, '--bg-y', 50);
                const offsetX = parseCSSVar(style, '--offset-x', 0);
                const offsetY = parseCSSVar(style, '--offset-y', 0);
                const parallaxOffset = parseCSSVar(style, '--parallax-offset', 0);
                const targetTileCssPx = parseCSSVar(style, '--tile-size', 100);
                gl.viewport(0, 0, width, height);
                const renderedW = width * (sizePercent / 100);
                const renderedH = renderedW * (imageHeight / imageWidth);
                const baseOriginX = (width - renderedW) * (bgX / 100);
                const baseOriginY = (height - renderedH) * (bgY / 100);
                const totalBgX = baseOriginX - offsetX * dpr;
                const totalBgY = baseOriginY - offsetY * dpr;
                const totalSubjX = baseOriginX + offsetX * dpr;
                const totalSubjY = baseOriginY + (offsetY + parallaxOffset) * dpr;
                gl.uniform2f(locs.uvScale, width / renderedW, height / renderedH);
                gl.uniform2f(locs.bgUVOffset, -totalBgX / renderedW, -totalBgY / renderedH);
                gl.uniform2f(locs.subjUVOffset, -totalSubjX / renderedW, -totalSubjY / renderedH);
                gl.uniform1f(locs.transitionTime, transitionTime);
                gl.uniform2f(locs.resolution, width, height);
                gl.uniform1f(locs.tileSize, targetTileCssPx * dpr);
                gl.drawArrays(gl.TRIANGLES, 0, 3);
            }
            rafId = requestAnimationFrame(renderFrame);
        };

        // --- 7. Initial Boot: Load Cycle 0 (playlist[0] -> playlist[1]) ---
        (async () => {
            try {
                const firstId = local.playlist[0];
                const secondId = local.playlist[1 % local.playlist.length];
                const firstPair = await loadScenePair(firstId);
                if (disposed) return;
                imageWidth = firstPair.bg.width;
                imageHeight = firstPair.bg.height;
                uploadLayer(0, firstPair.bg);
                uploadLayer(1, firstPair.subj);
                // Start rendering immediately while second pair loads in the background
                syncLoopState();
                const secondPair = await loadScenePair(secondId);
                if (disposed) return;
                uploadLayer(2, secondPair.bg);
                uploadLayer(3, secondPair.subj);
            } catch (err) {
                console.error(err);
            }
        })();

        onCleanup(() => {
            disposed = true;
            cancelAnimationFrame(rafId);
            window.removeEventListener('deviceorientation', handleDeviceOrientation);
            resizeObserver.disconnect();
            pairCache.forEach(({ bg, subj }) => {
                bg.close();
                subj.close();
            });
            pairCache.clear();
            textures.forEach((tex) => gl.deleteTexture(tex));
            gl.deleteBuffer(vbo);
            gl.deleteVertexArray(vao);
            gl.deleteProgram(program);
            gl.deleteShader(vs);
            gl.deleteShader(fs);
            document.removeEventListener('visibilitychange', handleVisibilityChange);
            intersectionObserver.disconnect();
        });
    });

    return (
        <canvas
            {...other}
            ref={canvas}
            style={Object.assign(other.style ?? {}, {
                'animation-timeline': '--parallax',
            })}
        />
    );
}
