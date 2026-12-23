// Reference renderer: the same engine built with the native compiler, so the
// WebAssembly output can be checked against it (scripts/compare-native.mjs).
//   native <models dir> <in.f32> <out.f32> <cab.f32|-> <4 corners> <x> <y> <slerp> <core?> <4 core> <4 eq>
#include <chrono>
#include <cstdio>
#include <cstdlib>
#include <fstream>
#include <iterator>
#include <string>
#include <vector>

extern "C" {
const char* mercury_error();
int mercury_block_size();
int mercury_load(const char*, const char*, const float*, int);
void mercury_corner(int, int);
void mercury_params(float, float, float, float, float, int, int);
void mercury_tone(int, const float*, const float*);
int mercury_cab(const float*, int);
int mercury_prepare();
void mercury_process(float*, int);
}

static std::string text(const std::string& path)
{
    std::ifstream f(path, std::ios::binary);
    return {std::istreambuf_iterator<char>(f), {}};
}
static std::vector<float> floats(const std::string& path)
{
    const std::string t = text(path);
    const auto* p = reinterpret_cast<const float*>(t.data());
    return {p, p + t.size() / 4};
}

int main(int argc, char** argv)
{
    if (argc != 21)
        return 2;
    auto num = [&](int i) { return static_cast<float>(std::atof(argv[i])); };
    const std::string dir = argv[1];
    const auto emb = floats(dir + "/profiles.bin");
    if (mercury_load(text(dir + "/bundle.json").c_str(), text(dir + "/knobs.json").c_str(), emb.data(),
                     static_cast<int>(emb.size() / 512)) < 0)
    {
        std::fprintf(stderr, "%s\n", mercury_error());
        return 1;
    }
    for (int i = 0; i < 4; ++i)
        mercury_corner(i, std::atoi(argv[5 + i]));
    mercury_params(0, 0, num(9), num(10), 18, std::atoi(argv[11]), 1);
    const float core[4] = {num(13), num(14), num(15), num(16)}, eq[4] = {num(17), num(18), num(19), num(20)};
    mercury_tone(std::atoi(argv[12]), core, eq);
    if (std::string(argv[4]) != "-")
    {
        const auto ir = floats(argv[4]);
        mercury_cab(ir.data(), static_cast<int>(ir.size()));
    }
    mercury_prepare();
    auto audio = floats(argv[2]);
    const auto t0 = std::chrono::steady_clock::now();
    for (std::size_t i = 0; i < audio.size(); i += mercury_block_size())
        mercury_process(audio.data() + i, static_cast<int>(std::min<std::size_t>(mercury_block_size(), audio.size() - i)));
    std::printf("%f", std::chrono::duration<double>(std::chrono::steady_clock::now() - t0).count());
    std::ofstream(argv[3], std::ios::binary).write(reinterpret_cast<const char*>(audio.data()), audio.size() * 4);
}
