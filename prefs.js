import Adw from 'gi://Adw';
import Gdk from 'gi://Gdk';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class AdaptivePanelPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const s = this.getSettings();
        const page = new Adw.PreferencesPage();
        window.add(page);
        const group = title => {
            const g = new Adw.PreferencesGroup({title});
            page.add(g);
            return g;
        };
        const toggle = (g, key, title, subtitle = '') => {
            const row = new Adw.SwitchRow({title, subtitle});
            s.bind(key, row, 'active', Gio.SettingsBindFlags.DEFAULT);
            g.add(row);
        };
        const spin = (g, key, title, lower, upper, step, subtitle = '') => {
            const row = new Adw.SpinRow({title, subtitle,
                adjustment: new Gtk.Adjustment({lower, upper, step_increment: step})});
            s.bind(key, row, 'value', Gio.SettingsBindFlags.DEFAULT);
            g.add(row);
        };
        const color = (g, key, title) => {
            const rgba = new Gdk.RGBA();
            rgba.parse(s.get_string(key));
            const button = new Gtk.ColorDialogButton({
                dialog: new Gtk.ColorDialog({with_alpha: false}),
                rgba, valign: Gtk.Align.CENTER});
            button.connect('notify::rgba', () => {
                const c = button.rgba;
                s.set_string(key, '#' + [c.red, c.green, c.blue]
                    .map(v => Math.round(v * 255).toString(16).padStart(2, '0')).join(''));
            });
            const row = new Adw.ActionRow({title});
            row.add_suffix(button);
            g.add(row);
        };

        const choice = (g, key, title, values, labels, subtitle = '') => {
            const row = new Adw.ComboRow({title, subtitle,
                model: Gtk.StringList.new(labels),
                selected: Math.max(0, values.indexOf(s.get_string(key)))});
            row.connect('notify::selected', () => s.set_string(key, values[row.selected]));
            g.add(row);
        };

        const colors = group('Colours');
        choice(colors, 'style', 'Style', ['macos', 'per-item'],
            ['macOS (one colour for the whole bar)', 'Per item'],
            'macOS picks white or black from the overall brightness behind the bar');
        choice(colors, 'mode', 'Mode', ['auto', 'light', 'dark'],
            ['Automatic', 'Always light', 'Always dark']);
        color(colors, 'light-color', 'Light foreground');
        color(colors, 'dark-color', 'Dark foreground');
        toggle(colors, 'subtle-shadow', 'Soft shadow under light text',
            'macOS style only');
        toggle(colors, 'halo', 'Glow on difficult backgrounds', 'Per item style only');

        const icons = group('Image icons');
        choice(icons, 'image-icons', 'Coloured tray icons (e.g. OBS, ChatGPT)',
            ['smart', 'original', 'tint', 'grey'],
            ['Smart (recommended)', 'Keep original colours', 'Monochrome tint',
                'Greyscale, flipped on dark bars'],
            'Smart leaves coloured icons alone and recolours black, white or grey ones');
        toggle(icons, 'image-icons-gate', 'Only recolour icons that are hard to see',
            'Smart mode only');
        const exclude = new Adw.EntryRow({
            title: 'Keep original colours for these icons (comma-separated)',
            text: s.get_string('image-icons-exclude'),
        });
        exclude.connect('changed', () => s.set_string('image-icons-exclude', exclude.text));
        icons.add(exclude);

        const look = group('Size');
        spin(look, 'icon-scale', 'Icon size (%)', 80, 150, 5,
            'The panel height stays fixed, so very large icons get clipped');
        spin(look, 'text-scale', 'Text size (%)', 80, 150, 5);
        spin(look, 'icon-boldness', 'Bolder icons', 0, 4, 1,
            'Adds a same-colour glow; 0 is off. Replaces the other icon shadows');

        const panel = group('Panel');
        toggle(panel, 'transparent-panel', 'Transparent panel',
            'Turn off if another extension styles the panel');
        spin(panel, 'panel-opacity', 'Black tint (%)', 0, 100, 5);

        const blur = group('Blur');
        toggle(blur, 'blur', 'Frosted background',
            'Do not combine with a separate panel blur extension');
        choice(blur, 'blur-mode', 'Blur type', ['static', 'live'],
            ['Static (blurred wallpaper, fastest)', 'Live (blurs what is behind)'],
            'Use Live only if Static looks wrong');
        spin(blur, 'blur-radius', 'Blur radius', 0, 60, 2);
        spin(blur, 'blur-tint-opacity', 'Tint strength (%)', 0, 100, 5);
        color(blur, 'blur-tint-color', 'Tint colour');

        const tuning = group('Detection');
        spin(tuning, 'poll-interval', 'Recheck interval (ms)', 0, 30000, 1000,
            '0 disables; used for video and scrolling content');
        spin(tuning, 'hysteresis', 'Flicker resistance (%)', 0, 100, 5);
        toggle(tuning, 'debug', 'Log decisions to the journal');
    }
}
