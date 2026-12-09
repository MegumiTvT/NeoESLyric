#pragma once

#include <algorithm>
#include <array>
#include <cmath>
#include <cstddef>
#include <cstdint>

namespace neo {

inline constexpr std::size_t panel_spectrum_band_count = 48;

// Convert the linear FFT magnitude bins returned by foobar2000's new FFT
// implementation into perceptually spaced, 0..100 display levels.
template<typename Sample>
inline std::array<std::uint8_t, panel_spectrum_band_count> aggregate_spectrum(
    const Sample* samples, std::size_t sampleCount, unsigned channels,
    unsigned fftSize, unsigned sampleRate) {
    std::array<std::uint8_t, panel_spectrum_band_count> result{};
    if (!samples || channels == 0 || fftSize < 2 || sampleRate == 0) return result;

    const auto bins = std::min<std::size_t>(sampleCount, fftSize / 2);
    const double nyquist = static_cast<double>(sampleRate) * 0.5;
    const double highHz = std::min(16000.0, nyquist);
    constexpr double lowHz = 30.0;
    if (bins <= 1 || highHz <= lowHz) return result;

    const double logRange = std::log(highHz / lowHz);
    for (std::size_t band = 0; band < panel_spectrum_band_count; ++band) {
        const double lowHzBand = lowHz * std::exp(logRange * static_cast<double>(band) / panel_spectrum_band_count);
        const double highHzBand = lowHz * std::exp(logRange * static_cast<double>(band + 1) / panel_spectrum_band_count);
        auto first = std::max<std::size_t>(1, static_cast<std::size_t>(std::floor(lowHzBand * fftSize / sampleRate)));
        auto last = std::min<std::size_t>(bins, static_cast<std::size_t>(std::ceil(highHzBand * fftSize / sampleRate)));
        if (last <= first) last = std::min<std::size_t>(bins, first + 1);

        float peak = 0.0f;
        for (auto bin = first; bin < last; ++bin) {
            const auto base = bin * channels;
            for (unsigned channel = 0; channel < channels; ++channel) {
                const double value = static_cast<double>(samples[base + channel]);
                if (std::isfinite(value)) peak = std::max(peak, static_cast<float>(std::abs(value)));
            }
        }
        // Values below -60 dB are visually indistinguishable from the noise
        // floor in this compact strip; exact and near silence stays at zero.
        if (peak <= 0.001f) continue;
        const double decibels = 20.0 * std::log10(static_cast<double>(peak));
        const double normalized = std::clamp((decibels + 60.0) * (100.0 / 60.0), 0.0, 100.0);
        result[band] = static_cast<std::uint8_t>(std::lround(normalized));
    }
    return result;
}

} // namespace neo
