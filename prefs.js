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

        const colors = group('Colours');
        const modes = ['auto', 'light', 'dark'];
        const combo = new Adw.ComboRow({title: 'Mode',
            model: Gtk.StringList.new(['Automatic', 'Always light', 'Always dark']),
            selected: Math.max(0, modes.indexOf(s.get_string('mode')))});
        combo.connect('notify::selected', () => s.set_string('mode', modes[combo.selected]));
        colors.add(combo);
        color(colors, 'light-color', 'Light foreground');
        color(colors, 'dark-color', 'Dark foreground');
        toggle(colors, 'uniform', 'Same colour for all items');
        toggle(colors, 'halo', 'Glow on difficult backgrounds');

        const panel = group('Panel');
        toggle(panel, 'transparent-panel', 'Transparent panel',
            'Turn off if another extension styles the panel');
        spin(panel, 'panel-opacity', 'Black tint (%)', 0, 100, 5);

        const tuning = group('Detection');
        spin(tuning, 'poll-interval', 'Recheck interval (ms)', 0, 10000, 250,
            '0 disables; used for video and scrolling content');
        spin(tuning, 'hysteresis', 'Flicker resistance (%)', 0, 100, 5);
        toggle(tuning, 'debug', 'Log decisions to the journal');
    }
}
