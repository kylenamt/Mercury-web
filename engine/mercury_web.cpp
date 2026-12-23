// C interface between the Mercury engine and the browser. It replaces the plugin's
// MercuryProcessor: same signal chain, same order, same constants, without JUCE.
//
//   input gain -> morph engine (48 kHz) -> EQ -> cab IR -> output gain
//
// The host always runs at 48 kHz (the browser resamples on decode), so the plugin's
// Resampler48k is not needed. Everything is called from one worker thread.

#include <algorithm>
#include <array>
#include <cmath>
#include <exception>
#include <memory>
#include <optional>
#include <string>
#include <vector>

#include "FftConvolver.h"
#include "Knobs.h"
#include "MorphEngine.h"
#include "MorphModel.h"
#include "ParametricEQ.h"

#ifdef __EMSCRIPTEN__
#include <emscripten/emscripten.h>
#define API extern "C" EMSCRIPTEN_KEEPALIVE
#else
#define API extern "C"
#endif

namespace
{
constexpr double kRate = 48000.0;
constexpr int kBlock = 256;
constexpr int kCorners = mercury::MorphEngine::kNumCorners;
constexpr int kKnobs = 4;
constexpr int kBands = 4;
constexpr double kMaxIrSeconds = 2.0;

// Linear 20 ms ramp, as juce::SmoothedValue in the plugin.
struct Gain
{
    float current = 1.0f, target = 1.0f, step = 0.0f;
    int left = 0;
    void set(float g)
    {
        if (g == target)
            return;
        target = g;
        left = static_cast<int>(kRate * 0.02);
        step = (target - current) / static_cast<float>(left);
    }
    void snap() { current = target; left = 0; }
    float next()
    {
        if (left > 0)
            current = --left == 0 ? target : current + step;
        return current;
    }
};

struct State
{
    mercury::MorphEngine engine;
    DSP::ParametricEqualizer eq{kBands, 1};
    mercury::FftConvolver cab;
    Gain input, output;
    std::vector<std::vector<float>> profiles;
    std::array<int, kCorners> corners{{-1, -1, -1, -1}};
    std::array<float, kKnobs> core{};
    std::array<float, kBands> eqDb{};
    float x = 0.5f, y = 0.5f;
    bool slerp = true, coreStage = false, cabOn = true, cabWasOn = true;
    bool prepared = false;
};

std::unique_ptr<State> s;
std::string error;

float toGain(float db) { return std::pow(10.0f, db * 0.05f); }

// Only one tone stage is live at a time; the other is held flat.
void applyToneStage()
{
    const bool core = s->coreStage && s->engine.hasKnobs();
    for (int i = 0; i < kBands; ++i)
        s->eq.setBandGain(static_cast<unsigned>(i), core ? 0.0f : s->eqDb[i]);
    for (int i = 0; i < kKnobs; ++i)
        s->engine.setKnobAmount(i, core ? s->core[i] : 0.0f);
}

// Same test as detectNormalizedEmbeddings() in the plugin: SLERP is only offered
// when the catalogue's embeddings all have practically the same length.
bool embeddingsNormalized(const std::vector<std::vector<float>>& profiles)
{
    if (profiles.size() < 8)
        return false;
    double lo = 1.0e300, hi = 0.0;
    for (const auto& p : profiles)
    {
        double sum = 0.0;
        for (float v : p)
            sum += double(v) * v;
        lo = std::min(lo, std::sqrt(sum));
        hi = std::max(hi, std::sqrt(sum));
    }
    return hi >= 1.0e-9 && (hi - lo) / hi < 0.02;
}
} // namespace

API const char* mercury_error() { return error.c_str(); }
API int mercury_block_size() { return kBlock; }

// Loads a model with its knobs and catalogue. Returns the number of profiles, or -1.
API int mercury_load(const char* bundle, const char* knobs, const float* embeddings, int count)
{
    try
    {
        auto next = std::make_unique<State>();
        auto model = mercury::MorphModel::fromBundleJson(bundle);
        const int dim = model->embeddingDim();
        for (int i = 0; i < count; ++i)
            next->profiles.emplace_back(embeddings + std::ptrdiff_t(i) * dim, embeddings + std::ptrdiff_t(i + 1) * dim);
        model->setEmbeddingsNormalized(embeddingsNormalized(next->profiles));
        auto k = mercury::Knobs::fromJson(knobs, dim, model->runSha8());
        next->engine.setModel(std::move(model));
        next->engine.setKnobs(std::move(k));
        next->engine.setUseSlerp(true);
        next->engine.setSmoothingTimeMs(18.0f);
        for (int i = 0; i < kCorners; ++i)
            next->engine.clearCorner(i);

        using Eq = DSP::ParametricEqualizer;
        auto& eq = next->eq;
        eq.prepare(kRate, 1);
        eq.setBandType(0, Eq::LowShelf);
        eq.setBandFrequency(0, 100.0f);
        eq.setBandType(1, Eq::Peak);
        eq.setBandFrequency(1, 800.0f);
        eq.setBandResonance(1, 0.7f);
        eq.setBandType(2, Eq::HighShelf);
        eq.setBandFrequency(2, 3000.0f);
        eq.setBandType(3, Eq::HighShelf);
        eq.setBandFrequency(3, 6500.0f);

        s = std::move(next);
        return count;
    }
    catch (const std::exception& e)
    {
        error = e.what();
        return -1;
    }
}

// profile = catalogue index, or -1 to clear. Corners: 0 BL, 1 BR, 2 TL, 3 TR.
API void mercury_corner(int corner, int profile)
{
    if (!s || corner < 0 || corner >= kCorners || s->corners[corner] == profile)
        return;
    const bool valid = profile >= 0 && profile < static_cast<int>(s->profiles.size());
    s->corners[corner] = valid ? profile : -1;
    if (valid)
        s->engine.setCorner(corner, s->profiles[profile]);
    else
        s->engine.clearCorner(corner);
}

API void mercury_params(float inputDb, float outputDb, float x, float y, float smoothMs, int slerp, int cabOn)
{
    if (!s)
        return;
    s->input.set(toGain(inputDb));
    s->output.set(toGain(outputDb));
    s->x = x;
    s->y = y;
    s->engine.setMorph(x, y);
    s->engine.setSmoothingTimeMs(smoothMs);
    s->slerp = slerp != 0;
    s->engine.setUseSlerp(s->slerp);
    s->cabOn = cabOn != 0;
}

// core = four offsets in progress units, eq = four gains in dB.
API void mercury_tone(int coreStage, const float* core, const float* eq)
{
    if (!s)
        return;
    s->coreStage = coreStage != 0;
    std::copy(core, core + kKnobs, s->core.begin());
    std::copy(eq, eq + kBands, s->eqDb.begin());
    applyToneStage();
}

// Where the current blend sits on each core knob before any offset, 0..1.
API void mercury_progress(float* out)
{
    std::fill(out, out + kKnobs, 0.5f);
    if (!s || s->engine.knobs() == nullptr)
        return;
    std::array<const std::vector<float>*, kCorners> corners{};
    for (int i = 0; i < kCorners; ++i)
        if (s->corners[i] >= 0)
            corners[i] = &s->profiles[s->corners[i]];
    std::vector<float> blend;
    const bool slerp = s->slerp && s->engine.model()->embeddingsNormalized();
    if (!mercury::MorphEngine::blendCorners(corners, s->x, s->y, slerp, blend))
        return;
    for (int k = 0; k < std::min(kKnobs, s->engine.knobs()->count()); ++k)
        out[k] = static_cast<float>(s->engine.knobs()->progress(blend, k));
}

// Mono 48 kHz impulse response, conditioned as in the plugin: cut at 2 s, trailing
// samples under -80 dB dropped, unit energy. n = 0 removes it. Returns the taps
// kept, or -1 if it is silent.
API int mercury_cab(const float* samples, int n)
{
    if (!s)
        return -1;
    if (n <= 0)
    {
        s->cab.clear();
        return 0;
    }
    std::vector<float> ir(samples, samples + std::min(n, static_cast<int>(kMaxIrSeconds * kRate)));
    float peak = 0.0f;
    for (float v : ir)
        peak = std::max(peak, std::abs(v));
    if (!(peak > 0.0f))
        return -1;
    while (ir.size() > 1 && std::abs(ir.back()) < peak * 1.0e-4f)
        ir.pop_back();
    double energy = 0.0;
    for (float v : ir)
        energy += double(v) * v;
    const float scale = static_cast<float>(1.0 / std::sqrt(energy));
    for (float& v : ir)
        v *= scale;
    s->cab.setImpulseResponse(ir.data(), static_cast<int>(ir.size()));
    s->cabWasOn = s->cabOn;
    return s->cab.irLength();
}

// Clears all signal history and jumps every smoother to its target.
API int mercury_prepare()
{
    if (!s)
        return -1;
    try
    {
        s->engine.prepare(kRate, kBlock);
        s->eq.clear();
        s->cab.resetState();
        s->input.snap();
        s->output.snap();
        s->prepared = true;
        return 0;
    }
    catch (const std::exception& e)
    {
        error = e.what();
        return -1;
    }
}

// Processes up to mercury_block_size() mono samples in place.
API void mercury_process(float* buf, int n)
{
    if (!s || !s->prepared || n <= 0 || n > kBlock)
        return;
    for (int i = 0; i < n; ++i)
        buf[i] *= s->input.next();
    s->engine.processBlock(buf, buf, n);
    s->eq.process(&buf, &buf, 1, static_cast<unsigned>(n));
    if (s->cabOn && s->cab.ready())
    {
        if (!s->cabWasOn)
            s->cab.resetState();
        s->cab.process(buf, buf, n);
    }
    s->cabWasOn = s->cabOn;
    for (int i = 0; i < n; ++i)
        buf[i] *= s->output.next();
}
