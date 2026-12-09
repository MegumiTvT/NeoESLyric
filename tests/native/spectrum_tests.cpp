#include "spectrum_bands.h"
#include <array>
#include <iostream>
#include <stdexcept>

using namespace neo;

static void require(bool value, const char* message) {
    if (!value) throw std::runtime_error(message);
}

int main() {
    try {
        std::array<float, 2048> fft{};
        const auto silent = aggregate_spectrum(fft.data(), fft.size(), 1, 4096, 48000);
        require(silent.size() == 48, "48 logarithmic bands");
        for (const auto value : silent) require(value == 0, "silence maps to zero");

        fft[7] = 1.0f; // about 82 Hz at 48 kHz / 4096
        const auto lowTone = aggregate_spectrum(fft.data(), fft.size(), 1, 4096, 48000);
        std::size_t lowBand = lowTone.size();
        for (std::size_t i = 0; i < lowTone.size(); ++i) if (lowTone[i]) { lowBand = i; break; }
        require(lowBand < 16, "low tone maps to low logarithmic bands");
        require(*std::max_element(lowTone.begin(), lowTone.end()) == 100, "full scale normalized to 100");

        fft.fill(0.0f); fft[682] = 0.5f; // about 8 kHz
        const auto highTone = aggregate_spectrum(fft.data(), fft.size(), 1, 4096, 48000);
        std::size_t highBand = highTone.size();
        for (std::size_t i = 0; i < highTone.size(); ++i) if (highTone[i]) { highBand = i; break; }
        require(highBand > lowBand && highBand < highTone.size(), "high tone maps above low tone");
        require(*std::max_element(highTone.begin(), highTone.end()) <= 100, "all levels stay in range");

        std::array<float, 4096> stereo{}; stereo[7 * 2 + 1] = -0.25f;
        const auto stereoTone = aggregate_spectrum(stereo.data(), 2048, 2, 4096, 48000);
        require(*std::max_element(stereoTone.begin(), stereoTone.end()) > 0, "stereo channel magnitude is retained");
        std::cout << "PASS 48 logarithmic FFT bands, normalization, stereo magnitude, and silence-to-zero\n";
        return 0;
    } catch (const std::exception& e) {
        std::cerr << "FAIL spectrum aggregation: " << e.what() << '\n';
        return 1;
    }
}
