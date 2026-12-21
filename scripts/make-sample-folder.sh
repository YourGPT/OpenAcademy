#!/usr/bin/env bash
# Makes samples/academy-sample/: a 30-second video folder in the upload format, with English as
# the original language, Spanish audio, captions in both, three chapters, a poster and a
# storyboard. Needs ffmpeg and cwebp. Used for the sample download and the end-to-end tests.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
out="$root/samples/academy-sample"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

rm -rf "$out"
mkdir -p "$out/audio" "$out/captions" "$out/chapters"

# Video: a moving test pattern with a 440 Hz tone as the "original" audio.
ffmpeg -loglevel error -y \
	-f lavfi -i "testsrc2=size=640x360:rate=24:duration=30" \
	-f lavfi -i "sine=frequency=440:sample_rate=44100:duration=30" \
	-c:v libx264 -preset veryfast -crf 32 -pix_fmt yuv420p -movflags +faststart \
	-c:a aac -b:a 64k -shortest "$out/academy-sample.mp4"

# Spanish audio: a 660 Hz tone, so you can hear the switch.
ffmpeg -loglevel error -y -f lavfi -i "sine=frequency=660:sample_rate=44100:duration=30" \
	-c:a aac -b:a 64k "$out/audio/es.m4a"

frame() { # $1 = seconds, $2 = output png
	ffmpeg -loglevel error -y -ss "$1" -i "$out/academy-sample.mp4" -frames:v 1 -vf "scale=320:180" "$2"
}
frame 0 "$tmp/c1.png"
frame 10 "$tmp/c2.png"
frame 20 "$tmp/c3.png"
cwebp -quiet -q 70 "$tmp/c1.png" -o "$out/chapters/01-intro.webp"
cwebp -quiet -q 70 "$tmp/c2.png" -o "$out/chapters/02-how-it-works.webp"
cwebp -quiet -q 70 "$tmp/c3.png" -o "$out/chapters/03-next-steps.webp"

frame 2 "$tmp/poster.png"
cwebp -quiet -q 75 "$tmp/poster.png" -o "$out/poster.webp"

# Storyboard: one row of 10 frames, 3 seconds apart.
ffmpeg -loglevel error -y -i "$out/academy-sample.mp4" -vf "fps=1/3,scale=160:90,tile=10x1" -frames:v 1 "$tmp/storyboard.png"
cwebp -quiet -q 60 "$tmp/storyboard.png" -o "$out/storyboard.webp"

cat > "$out/captions/en.vtt" <<'VTT'
WEBVTT

00:00:00.500 --> 00:00:04.000
Welcome to the sample lesson.

00:00:04.000 --> 00:00:09.500
This folder shows the upload format, with chapters and two languages.

00:00:10.000 --> 00:00:15.000
Here is how it works: the video holds the original audio.

00:00:15.000 --> 00:00:19.500
Each extra language adds an audio file and a captions file.

00:00:20.000 --> 00:00:25.000
Next steps: upload your own folder and publish it.

00:00:25.000 --> 00:00:29.500
Thanks for watching.
VTT

cat > "$out/captions/es.vtt" <<'VTT'
WEBVTT

00:00:00.500 --> 00:00:04.000
Te damos la bienvenida a la lección de ejemplo.

00:00:04.000 --> 00:00:09.500
Esta carpeta muestra el formato de subida, con capítulos y dos idiomas.

00:00:10.000 --> 00:00:15.000
Así funciona: el video tiene el audio original.

00:00:15.000 --> 00:00:19.500
Cada idioma extra añade un archivo de audio y uno de subtítulos.

00:00:20.000 --> 00:00:25.000
Próximos pasos: sube tu propia carpeta y publícala.

00:00:25.000 --> 00:00:29.500
Gracias por ver.
VTT

du -sh "$out"
find "$out" -type f | sort
