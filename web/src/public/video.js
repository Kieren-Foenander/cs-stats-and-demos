// Makes video files in the browser: frames of a canvas go in, and clips are put
// behind each other without being packed a second time.
import { registerAacEncoder } from "@mediabunny/aac-encoder";
import {
  AudioBufferSource, BlobSource, canEncodeAudio, CanvasSource, EncodedPacketSink, EncodedVideoPacketSource, getFirstEncodableVideoCodec, Input, MP4, Mp4OutputFormat, Output, StreamTarget,
} from "mediabunny";
import { films } from "./shelf.js";

/** Bits for each dot of each frame: 60 frames of 1080p a second come to 25 million. */
const BITS = 0.2;
const SOUND = 256_000;
/** Seconds between frames that can be jumped to. */
const KEYS = 2;
/** The first is what every phone and website plays. */
const CODECS = ["avc", "vp9", "av1"];
const NONE = "This browser cannot make videos. Chrome, Edge and Safari can.";

const mp4 = async (id, name) => new Output({ format: new Mp4OutputFormat({ fastStart: false }), target: new StreamTarget(await films.writable(id, name)) });

/** A video without sound, one frame after another. */
export async function silent(id, name, canvas, [width, height], fps) {
  if (!("VideoEncoder" in window)) throw new Error(NONE);
  const bitrate = Math.round(width * height * fps * BITS);
  const codec = await getFirstEncodableVideoCodec(CODECS, { width, height, bitrate });
  if (!codec) throw new Error(NONE);
  const output = await mp4(id, name);
  const frames = new CanvasSource(canvas, { codec, bitrate, keyFrameInterval: KEYS, latencyMode: "quality" });
  output.addVideoTrack(frames, { frameRate: fps });
  await output.start();
  return {
    /** Takes what is on the canvas, and waits if there is too much to do. */
    add: (number) => frames.add(number / fps, 1 / fps),
    finish: () => output.finalize(),
  };
}

/** Puts clips, `{file, start}`, one after another under a sound for all of them. */
export async function together(id, name, clips, sound) {
  if (!(await canEncodeAudio("aac", { numberOfChannels: 2, sampleRate: sound.sampleRate, bitrate: SOUND }))) registerAacEncoder();
  const output = await mp4(id, name);
  const tracks = await Promise.all(clips.map(({ file }) => new Input({ source: new BlobSource(file), formats: [MP4] }).getPrimaryVideoTrack()));
  const video = new EncodedVideoPacketSource(await tracks[0].getCodec());
  const audio = new AudioBufferSource({ codec: "aac", bitrate: SOUND });
  output.addVideoTrack(video);
  output.addAudioTrack(audio);
  await output.start();
  await Promise.all([
    audio.add(sound).then(() => audio.close()),
    (async () => {
      for (const [index, track] of tracks.entries()) {
        const meta = { decoderConfig: await track.getDecoderConfig() };
        for await (const packet of new EncodedPacketSink(track).packets()) await video.add(packet.clone({ timestamp: clips[index].start + packet.timestamp }), meta);
      }
      video.close();
    })(),
  ]);
  await output.finalize();
}
