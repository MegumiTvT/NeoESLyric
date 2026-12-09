"""Deterministic media fixtures for Stage 2D-2 (no downloads or external encoders)."""
from pathlib import Path
import hashlib
import io
import struct
import wave


def crc8(data):
    value = 0
    for octet in data:
        value ^= octet
        for _ in range(8): value = ((value << 1) ^ (0x07 if value & 0x80 else 0)) & 0xff
    return value


def crc16(data):
    value = 0
    for octet in data:
        value ^= octet << 8
        for _ in range(8): value = ((value << 1) ^ (0x8005 if value & 0x8000 else 0)) & 0xffff
    return value


def block(kind, data, last=False):
    return bytes([kind | (0x80 if last else 0)]) + len(data).to_bytes(3, 'big') + data


def emit(path, data):
    if path.exists() and path.read_bytes() != data:
        raise RuntimeError("Existing fixture differs; preserve and inspect it: " + str(path))
    if not path.exists(): path.write_bytes(data)


def jpeg(color=(52, 105, 139)):
    from PIL import Image
    image = Image.new('RGB', (1200, 1200), color)
    data = io.BytesIO(); image.save(data, 'JPEG', quality=93)
    return data.getvalue()


def flac(path, comments, picture=None):
    rate, samples, size = 16000, 16000 * 24, 256
    stream = struct.pack('>HH', size, size) + b'\0' * 6
    stream += ((rate << 44) | (15 << 36) | samples).to_bytes(8, 'big')
    stream += hashlib.md5(b'\0\0' * samples).digest()
    vendor = b'NeoESLyric isolated synthetic test'
    entries = [f'{key}={value}'.encode('utf-8') for key, values in comments.items() for value in values]
    vorbis = struct.pack('<I', len(vendor)) + vendor + struct.pack('<I', len(entries))
    vorbis += b''.join(struct.pack('<I', len(value)) + value for value in entries)
    blocks = [(0, stream), (4, vorbis)]
    if picture is not None:
        mime = b'image/jpeg'
        payload = struct.pack('>II', 3, len(mime)) + mime + struct.pack('>I', 0)
        payload += struct.pack('>IIIII', 1200, 1200, 24, 0, len(picture)) + picture
        blocks.append((6, payload))
    output = b'fLaC' + b''.join(block(kind, data, index == len(blocks) - 1) for index, (kind, data) in enumerate(blocks))
    for number in range(samples // size):
        header = b'\xff\xf8\x60\x08' + chr(number).encode('utf-8') + bytes([size - 1])
        frame = header + bytes([crc8(header)]) + b'\x00\x00\x00'  # constant signed 16-bit zero subframe
        output += frame + struct.pack('>H', crc16(frame))
    emit(path, output)


def read_flac(path):
    data = path.read_bytes()
    if data[:4] != b'fLaC': raise AssertionError('Fixture is not FLAC')
    cursor, comments, pictures = 4, {}, []
    while True:
        kind, length = data[cursor] & 0x7f, int.from_bytes(data[cursor+1:cursor+4], 'big')
        last = bool(data[cursor] & 0x80); payload = data[cursor+4:cursor+4+length]; cursor += 4 + length
        if kind == 4:
            index = 4 + struct.unpack_from('<I', payload)[0]
            total = struct.unpack_from('<I', payload, index)[0]; index += 4
            for _ in range(total):
                count = struct.unpack_from('<I', payload, index)[0]; index += 4
                text = payload[index:index+count].decode('utf-8'); index += count
                key, value = text.split('=', 1); comments.setdefault(key.upper(), []).append(value)
        if kind == 6:
            index = 4
            count = struct.unpack_from('>I', payload, index)[0]; index += 4 + count
            count = struct.unpack_from('>I', payload, index)[0]; index += 4 + count
            index += 16
            count = struct.unpack_from('>I', payload, index)[0]; index += 4
            pictures.append(payload[index:index+count])
        if last: break
    return {'tags': comments, 'pictures': [hashlib.sha256(value).hexdigest() for value in pictures],
            'audioSha256': hashlib.sha256(data[cursor:]).hexdigest(), 'bytes': len(data)}


def create(root):
    """Create only deterministic project-owned sources; portable acceptance copies these."""
    root.mkdir(parents=True, exist_ok=True)
    cover = jpeg()
    emit(root / 'candidate-cover.jpg', cover)
    flac(root / 'incomplete.flac', {'TITLE': ['NeoESLyric Tag Incomplete'], 'ARTIST': ['Preserved Artist'],
                                  'COMMENT': ['keep punctuation : / ='], 'CUSTOM_MULTI': ['one', 'two']})
    flac(root / 'low.flac', {'TITLE': ['NeoESLyric Low Confidence'], 'COMMENT': ['low confirmation fixture']})
    flac(root / 'preserved.flac', {'TITLE': ['NeoESLyric Preserve Existing'], 'ARTIST': ['Preserved Artist'],
                                 'LYRICS': ['[00:00.00]Original embedded lyrics'], 'COMMENT': ['preserve cover and lyrics']}, jpeg((153, 56, 83)))
    flac(root / 'readonly.flac', {'TITLE': ['NeoESLyric Readonly Fallback']})
    wave_data = io.BytesIO()
    with wave.open(wave_data, 'wb') as output:
        output.setnchannels(1); output.setsampwidth(2); output.setframerate(16000); output.writeframes(b'\0\0' * 16000 * 24)
    emit(root / 'fallback.wav', wave_data.getvalue())
    emit(root / 'fallback.cue', b'TITLE "NeoESLyric CUE Fallback"\nFILE "fallback.wav" WAVE\n  TRACK 01 AUDIO\n    TITLE "NeoESLyric CUE Fallback"\n    INDEX 01 00:00:00\n')
    return {path.name: hashlib.sha256(path.read_bytes()).hexdigest() for path in root.iterdir() if path.is_file()}
