# Adaptive Panel Colors

**A GNOME Shell top bar that stays readable on any wallpaper.**

Adaptive Panel Colors looks at what is behind the panel and switches its text
and icons between light and dark, in the spirit of the macOS menu bar.

![Image](/img.png)

## Features

- **Automatic contrast.** Light text on dark backgrounds, dark text on light
  ones, with a short fade between them.
- **Two colour styles.** One colour for the whole bar, or a colour per item.
- **Smart tray icons.** Black, white and grey icons are recoloured when they are
  hard to see. Coloured icons keep their colours.
- **Frosted panel.** Optional blur with adjustable radius and tint.
- **Adjustable sizing.** Scale icons and text, and give icons extra weight.


## Requirements

- GNOME Shell 51
- Optional: the AppIndicator extension, if you want tray icons in the panel

## Installation

Download `adaptive-panel@chahalarsh.github.io.zip`, then run:

```bash
gnome-extensions install --force adaptive-panel@chahalarsh.github.io.zip
```

Log out and back in, then enable the extension:

```bash
gnome-extensions enable adaptive-panel@chahalarsh.github.io
```


## How it works

The extension samples a few pixels along the panel and compares the WCAG
contrast of the light and dark colours against them. A generated stylesheet
applies the result. Tray icon images are analysed directly and recoloured with a
small shader. Disabling the extension reverts all of its changes.

## Uninstall

```bash
gnome-extensions uninstall adaptive-panel@chahalarsh.github.io
```
