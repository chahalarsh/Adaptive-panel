import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Shell from 'gi://Shell';
import St from 'gi://St';

import {Extension} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

Gio._promisify(Shell.Screenshot.prototype, 'pick_color');

const CLASSES = ['apc-light', 'apc-dark', 'apc-halo'];
// These draw their own coloured pill, so recolouring them would hurt.
const SKIP = ['screen-recording-indicator', 'screen-sharing-indicator'];

function luminance(r, g, b) {
    const f = c => {
        c /= 255;
        return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    };
    return 0.2126 * f(r) + 0.7152 * f(g) + 0.0722 * f(b);
}

const contrast = (a, b) => (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);

function parseHex(value, fallback) {
    const hex = /^#[0-9a-f]{6}$/i.test(value) ? value : fallback;
    return [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16));
}

// Average of the worst and the median contrast, so one bad patch counts.
function score(fg, backgrounds) {
    const c = backgrounds.map(bg => contrast(fg, bg)).sort((a, b) => a - b);
    return {worst: c[0], value: (c[0] + c[Math.floor(c.length / 2)]) / 2};
}

export default class AdaptivePanelExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._screenshot = new Shell.Screenshot();
        this._state = new WeakMap();
        this._cancel = {cancelled: false};
        this._running = false;
        this._dirty = false;
        this._soonId = 0;
        this._lateId = 0;
        this._pollId = 0;
        this._cssFile = null;

        const changed = () => this._queue();

        this._settings.connectObject('changed', () => {
            this._loadCss();
            this._startPolling();
            this._queue();
        }, this);

        this._background = new Gio.Settings({schema_id: 'org.gnome.desktop.background'});
        this._background.connectObject('changed', changed, this);
        this._interface = new Gio.Settings({schema_id: 'org.gnome.desktop.interface'});
        this._interface.connectObject('changed::color-scheme', changed, this);

        global.display.connectObject(
            'notify::focus-window', changed,
            'restacked', changed,
            'grab-op-end', changed,
            'in-fullscreen-changed', changed, this);
        global.window_manager.connectObject(
            'switch-workspace', changed,
            'map', changed,
            'destroy', changed,
            'minimize', changed,
            'unminimize', changed,
            'size-changed', changed, this);
        Main.overview.connectObject('shown', changed, 'hidden', changed, this);
        Main.layoutManager.connectObject(
            'monitors-changed', changed,
            'startup-complete', changed, this);
        St.ThemeContext.get_for_stage(global.stage).connectObject('changed', changed, this);

        this._loadCss();
        this._startPolling();
        this._queue();
    }

    disable() {
        this._cancel.cancelled = true;
        for (const id of [this._soonId, this._lateId, this._pollId]) {
            if (id)
                GLib.source_remove(id);
        }
        this._soonId = this._lateId = this._pollId = 0;

        for (const emitter of [
            this._settings, this._background, this._interface, global.display,
            global.window_manager, Main.overview, Main.layoutManager,
            St.ThemeContext.get_for_stage(global.stage),
        ])
            emitter.disconnectObject(this);

        for (const actor of this._items())
            CLASSES.forEach(c => actor.remove_style_class_name(c));
        Main.panel.remove_style_class_name('apc-transparent');
        this._unloadCss();

        this._settings = this._background = this._interface = null;
        this._screenshot = this._state = null;
    }

    _items() {
        const {_leftBox, _centerBox, _rightBox} = Main.panel;
        return [_leftBox, _centerBox, _rightBox]
            .flatMap(box => box.get_children())
            .map(container => container.child ?? container.get_first_child())
            .filter(actor => actor?.add_style_class_name &&
                !SKIP.some(c => actor.has_style_class_name(c)));
    }

    _unloadCss() {
        if (!this._cssFile)
            return;
        const theme = St.ThemeContext.get_for_stage(global.stage).get_theme();
        theme.unload_stylesheet(this._cssFile);
        try {
            this._cssFile.delete(null);
        } catch (e) {
            console.debug(`adaptive-panel: ${e.message}`);
        }
        this._cssFile = null;
    }

    _loadCss() {
        this._unloadCss();
        const s = this._settings;
        const colors = {
            light: parseHex(s.get_string('light-color'), '#ffffff'),
            dark: parseHex(s.get_string('dark-color'), '#1a1a1a'),
        };
        let css = '';
        for (const [name, other] of [['light', 'dark'], ['dark', 'light']]) {
            const fg = `rgb(${colors[name].join(',')})`;
            const halo = `rgba(${colors[other].join(',')},0.75)`;
            const b = `#panel .panel-button.apc-${name}`;
            css += `${b}, ${b}:hover, ${b}:active, ${b}:checked, ${b}:focus,
                ${b} StLabel, ${b} StIcon { color: ${fg}; }
                ${b} .workspace-dot { background-color: ${fg}; }
                ${b}.apc-halo StLabel { text-shadow: 0 0 3px ${halo}; }
                ${b}.apc-halo StIcon { icon-shadow: 0 0 3px ${halo}; }\n`;
        }
        const alpha = s.get_int('panel-opacity') / 100;
        css += `#panel.apc-transparent, #panel.apc-transparent:overview {
            background-color: rgba(0,0,0,${alpha}); }\n`;

        this._cssFile = Gio.File.new_for_path(
            GLib.build_filenamev([GLib.get_user_runtime_dir(), 'adaptive-panel.css']));
        this._cssFile.replace_contents(new TextEncoder().encode(css), null, false,
            Gio.FileCreateFlags.REPLACE_DESTINATION, null);
        St.ThemeContext.get_for_stage(global.stage).get_theme()
            .load_stylesheet(this._cssFile);

        if (s.get_boolean('transparent-panel'))
            Main.panel.add_style_class_name('apc-transparent');
        else
            Main.panel.remove_style_class_name('apc-transparent');
    }

    _startPolling() {
        if (this._pollId)
            GLib.source_remove(this._pollId);
        this._pollId = 0;
        const ms = this._settings.get_int('poll-interval');
        if (ms === 0)
            return;
        this._pollId = GLib.timeout_add(GLib.PRIORITY_LOW, Math.max(ms, 250), () => {
            this._update();
            return GLib.SOURCE_CONTINUE;
        });
    }

    // One quick pass, then a second one after animations and wallpaper fades.
    _queue() {
        const later = (field, ms) => {
            if (this[field])
                GLib.source_remove(this[field]);
            this[field] = GLib.timeout_add(GLib.PRIORITY_DEFAULT, ms, () => {
                this[field] = 0;
                this._update();
                return GLib.SOURCE_REMOVE;
            });
        };
        later('_soonId', 120);
        later('_lateId', 900);
    }

    async _update() {
        // Shell.Screenshot cannot run two picks at once.
        if (this._running) {
            this._dirty = true;
            return;
        }
        this._running = true;
        const cancel = this._cancel;
        try {
            await this._apply(cancel);
        } catch (e) {
            console.warn(`adaptive-panel: ${e.message}`);
        }
        if (cancel !== this._cancel || cancel.cancelled)
            return;
        this._running = false;
        if (this._dirty) {
            this._dirty = false;
            this._queue();
        }
    }

    async _sample(actor, cancel) {
        const [x, y] = actor.get_transformed_position();
        const [w] = actor.get_transformed_size();
        const [, panelY] = Main.panel.get_transformed_position();
        const [, panelH] = Main.panel.get_transformed_size();
        if (![x, y, w, panelY, panelH].every(Number.isFinite) || w < 2)
            return [];

        // Rows at the panel edges, clear of glyphs and hover pills.
        const values = [];
        for (const fx of [0.2, 0.5, 0.8]) {
            for (const py of [panelY + 1, panelY + panelH - 2]) {
                const px = Math.round(x + w * fx);
                if (px < 0 || px >= global.stage.width || py < 0)
                    continue;
                const [color] = await this._screenshot.pick_color(px, Math.round(py));
                if (cancel.cancelled)
                    return [];
                values.push(luminance(color.red, color.green, color.blue));
            }
        }
        return values;
    }

    _choose(actor, samples, s) {
        const light = luminance(...parseHex(s.get_string('light-color'), '#ffffff'));
        const dark = luminance(...parseHex(s.get_string('dark-color'), '#1a1a1a'));
        const scores = {light: score(light, samples), dark: score(dark, samples)};
        const forced = s.get_string('mode');
        const current = this._state.get(actor);

        let next = scores.light.value >= scores.dark.value ? 'light' : 'dark';
        const margin = 1 + s.get_int('hysteresis') / 100;
        if (current && next !== current &&
            scores[next].value < scores[current].value * margin)
            next = current;
        if (forced !== 'auto')
            next = forced;

        this._state.set(actor, next);
        const halo = s.get_boolean('halo') && scores[next].worst < 4.5;
        const wanted = {
            'apc-light': next === 'light',
            'apc-dark': next === 'dark',
            'apc-halo': halo,
        };
        for (const [name, on] of Object.entries(wanted)) {
            if (on !== actor.has_style_class_name(name)) {
                if (on)
                    actor.add_style_class_name(name);
                else
                    actor.remove_style_class_name(name);
            }
        }
        if (s.get_boolean('debug')) {
            console.log(`adaptive-panel: ${actor.accessible_name || actor.constructor.name} ` +
                `lum=[${samples.map(v => v.toFixed(2))}] -> ${next}`);
        }
    }

    async _apply(cancel) {
        const s = this._settings;
        // Hidden in fullscreen: sampling would read the app, not the panel.
        if (!Main.layoutManager.panelBox.visible || !Main.panel.mapped)
            return;

        const items = this._items().filter(a => a.mapped);
        const results = [];
        for (const actor of items) {
            const samples = await this._sample(actor, cancel);
            if (cancel.cancelled)
                return;
            results.push([actor, samples]);
        }

        if (s.get_boolean('uniform')) {
            const all = results.flatMap(([, v]) => v);
            results.forEach(r => (r[1] = all));
        }
        for (const [actor, samples] of results) {
            // The actor may have been removed while we were sampling.
            if (samples.length && this._items().includes(actor))
                this._choose(actor, samples, s);
        }
    }
}
