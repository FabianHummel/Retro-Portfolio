import { createMousePosition } from "@solid-primitives/mouse";
import { Component, createEffect, createSignal, For, JSX, onCleanup, onMount } from "solid-js";

export function Background2(props: JSX.HTMLAttributes<HTMLDivElement>) {

    const pos = createMousePosition(window, {
        touch: false
    });

    window.addEventListener("deviceorientation", (event) => {
        setDepthX(event.gamma / 4.0);
        setDepthY(event.beta / 10.0);
    });

    function sineSmoothstep(x) {
        if (x <= -1) return -1;
        if (x >= 1) return 1;
        return Math.sin((Math.PI / 2) * x);
    }

    const DEPTH_FACTOR = 5;

    createEffect(() => {
        setDepthX(DEPTH_FACTOR * (sineSmoothstep(pos.x / window.innerWidth * 2 - 1)));
    });

    createEffect(() => {
        setDepthY(DEPTH_FACTOR * (sineSmoothstep((pos.y - window.scrollY) / window.innerHeight) * 2 - 1));
    });

    const [depthX, setDepthX] = createSignal(0.0);
    const [depthY, setDepthY] = createSignal(0.0);

    let backgroundRef!: HTMLDivElement;

    const [numTilesX, setNumTilesX] = createSignal(0);
    const [numTilesY, setNumTilesY] = createSignal(0);

    const TILE_SCALE = 50

    function onWindowResize() {
        setNumTilesX(Math.ceil(backgroundRef.clientWidth / TILE_SCALE));
        setNumTilesY(Math.ceil(backgroundRef.clientHeight / TILE_SCALE));
    }

    onMount(() => {
        window.addEventListener("resize", onWindowResize);
        onWindowResize();
    });

    onCleanup(() => {
        window.removeEventListener("resize", onWindowResize);
    });

    return (
        <div ref={backgroundRef} {...props}>
            <For each={[...Array(numTilesX()).keys()]}>
                {i => (
                    <For each={[...Array(numTilesY()).keys()]}>
                        {j => (
                            <div class="background-image-tile background-3" classList={{ "nice": i === 17 && j === 5 }} style={{
                                "--offset-x": depthX() + "px",
                                "--offset-y": depthY() + "px",
                                "animation-timeline": "--parallax",
                                "clip-path": `xywh(${i * TILE_SCALE}px ${j * TILE_SCALE}px ${TILE_SCALE}px ${TILE_SCALE}px)`,
                                "animation-delay": `${i * 200 + j * 50}ms`
                            }} />
                        )}
                    </For>
                )}
            </For>
        </div>
    );
}
