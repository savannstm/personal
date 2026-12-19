export interface FfmpegVariant {
    consumers: [string, string][];
    decoders: string;
    demuxers: string;
    parsers: string;
    encoders?: string;
    extra?: string;
    filters?: string;
    muxers?: string;
    // False leaves it out of PGO training, whose chain lacks the libraries it links.
    training?: boolean;
}

export const FFMPEG_VARIANTS: Record<string, FfmpegVariant> = {
    // The editor in cpsi/quester: plays package media and converts it into web formats. No GPL libraries.
    quester: {
        consumers: [["quester", "FFMPEG_ROOT"]],
        decoders:
            "aac,ac3,adpcm_ima_wav,adpcm_ms,alac,apng,bmp,eac3,flac,gif,h264,hevc,libdav1d,mjpeg,mp2float,mp3float,mpeg1video,mpeg2video,mpeg4,msmpeg4v1,msmpeg4v2,msmpeg4v3,opus,pcm_alaw,pcm_f32be,pcm_f32le,pcm_mulaw,pcm_s16be,pcm_s16le,pcm_s24be,pcm_s24le,pcm_s32be,pcm_s32le,pcm_s8,pcm_u8,png,rawvideo,theora,vc1,vorbis,vp8,vp9,webp,webp_anim,wmapro,wmav1,wmav2,wmv1,wmv2,wmv3",
        demuxers:
            "aac,ac3,apng,asf,avi,eac3,flac,gif,image2,image_bmp_pipe,image_jpeg_pipe,image_png_pipe,image_webp_pipe,matroska,mov,mp3,mpegps,ogg,wav,webp_anim,yuv4mpegpipe",
        // FFmpeg's own where they are good: its Opus and Vorbis encoders are experimental, and it has none for the rest.
        encoders:
            "aac,flac,gif,libkvazaar,libmp3lame,libopenh264,libopus,librav1e,libvorbis,libvpx_vp8,libvpx_vp9,libwebp,libwebp_anim,mjpeg,pcm_s16le,png",
        muxers: "avif,flac,gif,image2,ipod,mp3,mp4,ogg,opus,wav,webm,webp",
        parsers: "aac,ac3,av1,bmp,flac,gif,h264,hevc,mjpeg,mpeg4video,mpegaudio,mpegvideo,opus,png,vc1,vorbis,vp8,vp9,webp",
        // The network is for previewing linked media. FFmpeg's configure needs --static to see what static libraries need.
        extra: '--enable-libdav1d --enable-libkvazaar --enable-libmp3lame --enable-libopenh264 --enable-libopus --enable-librav1e --enable-libvorbis --enable-libvpx --enable-libwebp --enable-zlib --enable-network --enable-schannel --enable-protocol=http,https,tcp,tls --pkg-config-flags=--static --extra-libs="-lmpg123 -lshlwapi"',
        training: false,
    },
    rap: {
        consumers: [["rap", "RAP_FFMPEG_ROOT"]],
        decoders:
            "aac,ac3,alac,dca,eac3,flac,mp3float,opus,pcm_f32be,pcm_f32le,pcm_s16be,pcm_s16le,pcm_s24be,pcm_s24le,pcm_s32be,pcm_s32le,pcm_u8,truehd,vorbis",
        demuxers: "aac,ac3,aiff,avi,caf,dts,eac3,flac,matroska,mov,mp3,ogg,truehd,wav",
        filters: "aformat,alimiter,aresample,firequalizer",
        parsers: "aac,ac3,dca,flac,mlp,mpegaudio,opus,vorbis",
    },
    trap: {
        consumers: [["rap", "TRAP_FFMPEG_ROOT"]],
        decoders: "aac,alac,flac,mp3float,opus,pcm_f32le,pcm_s16le,pcm_s24le,pcm_s32le,pcm_u8,vorbis",
        demuxers: "aac,aiff,avi,flac,matroska,mov,mp3,ogg,wav",
        filters: "aformat,alimiter,aresample,firequalizer",
        parsers: "aac,flac,mpegaudio,opus,vorbis",
    },
    rpgmtranslate: {
        consumers: [["rpgmtranslate", "FFMPEG_ROOT"]],
        decoders:
            "aac,adpcm_ima_wav,adpcm_ms,flac,h264,mjpeg,mp2float,mp3float,mpeg1video,mpeg2video,mpeg4,msmpeg4v1,msmpeg4v2,msmpeg4v3,opus,pcm_f32be,pcm_f32le,pcm_s16be,pcm_s16le,pcm_s24be,pcm_s24le,pcm_s32be,pcm_s32le,pcm_u8,pcm_s8,pcm_mulaw,pcm_alaw,pcm_dvd,theora,vc1,vorbis,vp8,vp9,wmav1,wmav2,wmv1,wmv2,wmv3",
        demuxers: "asf,avi,flac,matroska,mov,mp3,mpegps,ogg,wav",
        parsers: "h264,mpeg4video,mpegvideo,vc1",
    },
    vu: {
        consumers: [["vu", "FFMPEG_ROOT"]],
        decoders: "libdav1d,h264,hevc,vp8,vp9,mpeg4,theora,gif,apng,webp,webp_anim",
        demuxers: "matroska,mov,avi,ogg,gif,apng,webp,webp_anim",
        extra: "--enable-libdav1d --enable-zlib",
        parsers: "av1,h264,hevc,vp8,vp9,mpeg4video,gif,png",
    },
};

export function ffmpegCodecArgs({
    decoders,
    demuxers,
    encoders,
    extra,
    filters,
    muxers,
    parsers,
}: FfmpegVariant): string {
    const flags = [extra, `--enable-decoder=${decoders}`, `--enable-demuxer=${demuxers}`, `--enable-parser=${parsers}`];
    if (encoders) {
        flags.push(`--enable-encoder=${encoders}`);
    }
    if (muxers) {
        flags.push(`--enable-muxer=${muxers}`);
    }
    if (filters) {
        flags.push(`--enable-filter=${filters}`);
    }
    return flags.filter(Boolean).join(" ");
}
