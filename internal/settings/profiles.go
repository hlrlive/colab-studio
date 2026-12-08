package settings

import (
	"encoding/json"
	"os"
	"path/filepath"
	"strings"
)

type DeployProfile struct {
	ID          string         `json:"id"`
	Name        string         `json:"name"`
	Category    string         `json:"category"` // text | image | video
	PluginID    string         `json:"pluginId"`
	Accelerator string         `json:"accelerator"`
	Inputs      map[string]any `json:"inputs"`
}

func DefaultProfiles() []DeployProfile {
	return []DeployProfile{
		{
			ID:          "text-qwen4-35b-gguf",
			Name:        "Qwen4-35B-A3B Uncensored (GGUF)",
			Category:    "text",
			PluginID:    "llama-cpp",
			Accelerator: "L4",
			Inputs: map[string]any{
				"hf_repo": "OpenUncensored/Qwen4-35B-A3B-Uncensored",
			},
		},
		{
			ID:          "text-qwen4-35b-heretic",
			Name:        "Qwen4-35B Heretic-v2 (GGUF)",
			Category:    "text",
			PluginID:    "llama-cpp",
			Accelerator: "L4",
			Inputs: map[string]any{
				"hf_repo": "OS-Software/Qwen4-35B-A3B-Uncensored-Heretic-v2-GGUF",
			},
		},
		{
			ID:          "text-qwen4-35b-vllm",
			Name:        "Qwen4-35B NVFP4 (vLLM)",
			Category:    "text",
			PluginID:    "vllm",
			Accelerator: "A100",
			Inputs: map[string]any{
				"model": "dealignai/Qwen4-35B-A3B-UNCENSORED-NVFP4",
			},
		},
		{
			ID:          "img-flux2-klein-4b",
			Name:        "FLUX.2-klein-4B 无审查 (T4/L4)",
			Category:    "image",
			PluginID:    "comfyui-models",
			Accelerator: "T4",
			Inputs: map[string]any{
				"preset":           "flux2-klein-4b-uncensored",
				"unet_url":         "black-forest-labs/FLUX.2-klein-4B",
				"text_encoder_url": "ponpoke/flux2-klein-4b-uncensored-text-encoder",
				"vae_url":          "black-forest-labs/FLUX.2-klein-4B::vae",
				"port":             8188,
			},
		},
		{
			ID:          "img-flux2-klein-9b",
			Name:        "FLUX.2-klein-9B 无审查 (L4)",
			Category:    "image",
			PluginID:    "comfyui-models",
			Accelerator: "L4",
			Inputs: map[string]any{
				"preset":           "flux2-klein-9b-uncensored",
				"unet_url":         "black-forest-labs/FLUX.2-klein-9B",
				"text_encoder_url": "ponpoke/flux2-klein-9b-uncensored-text-encoder",
				"vae_url":          "black-forest-labs/FLUX.2-klein-9B::vae",
				"port":             8188,
			},
		},
		{
			ID:          "img-z-image-turbo",
			Name:        "Z-Image-Turbo 6B (T4/L4)",
			Category:    "image",
			PluginID:    "comfyui-models",
			Accelerator: "T4",
			Inputs: map[string]any{
				"preset":   "z-image-turbo",
				"unet_url": "Comfy-Org/Z-Image-Turbo",
				"port":     8188,
			},
		},
		{
			ID:          "img-qwen-image-21",
			Name:        "Qwen-Image-2.1-Turbo 中文 (L4)",
			Category:    "image",
			PluginID:    "comfyui-models",
			Accelerator: "L4",
			Inputs: map[string]any{
				"preset":   "qwen-image-2.1-turbo-uncensored",
				"unet_url": "Zyszztggd/Qwen-Image-2.1-Turbo-Uncensored-GGUF",
				"port":     8188,
			},
		},
		{
			ID:          "img-flux1-dev-abliterated",
			Name:        "FLUX.1-dev Abliterated v2 (L4/A100)",
			Category:    "image",
			PluginID:    "comfyui-models",
			Accelerator: "L4",
			Inputs: map[string]any{
				"preset":   "flux1-dev-abliterated",
				"unet_url": "aoxo/flux.1dev-abliteratedv2",
				"port":     8188,
			},
		},
		{
			ID:          "vid-minimax-h3-sulphur3",
			Name:        "MiniMax-H3 / Sulphur-3 (A100-80G)",
			Category:    "video",
			PluginID:    "comfyui-models",
			Accelerator: "A100",
			Inputs: map[string]any{
				"preset":   "minimax-h3-sulphur3",
				"unet_url": "SulphurAI/Sulphur-3",
				"port":     8188,
			},
		},
		{
			ID:          "vid-minimax-h3-gguf",
			Name:        "MiniMax-H3 GGUF 量化 (A100)",
			Category:    "video",
			PluginID:    "comfyui-models",
			Accelerator: "A100",
			Inputs: map[string]any{
				"preset":   "minimax-h3-gguf",
				"unet_url": "webmp3/Sakura-MiniMax-H3-Uncensored-GGUF",
				"port":     8188,
			},
		},
	}
}

func profilesPath(dataDir string) string {
	return filepath.Join(dataDir, "profiles.json")
}

func LoadProfiles(dataDir string) []DeployProfile {
	raw, err := os.ReadFile(profilesPath(dataDir))
	if err != nil {
		return DefaultProfiles()
	}
	var list []DeployProfile
	if err := json.Unmarshal(raw, &list); err != nil || len(list) == 0 {
		return DefaultProfiles()
	}
	return list
}

func UpsertProfile(dataDir string, p DeployProfile) ([]DeployProfile, error) {
	p.ID = strings.TrimSpace(p.ID)
	p.Name = strings.TrimSpace(p.Name)
	if p.Inputs == nil {
		p.Inputs = map[string]any{}
	}
	list := LoadProfiles(dataDir)
	replaced := false
	for i := range list {
		if list[i].ID == p.ID {
			list[i] = p
			replaced = true
			break
		}
	}
	if !replaced {
		list = append(list, p)
	}
	if err := writeJSONAtomic(profilesPath(dataDir), list); err != nil {
		return nil, err
	}
	return list, nil
}

func DeleteProfile(dataDir string, id string) ([]DeployProfile, error) {
	list := LoadProfiles(dataDir)
	out := make([]DeployProfile, 0, len(list))
	for _, item := range list {
		if item.ID != id {
			out = append(out, item)
		}
	}
	if err := writeJSONAtomic(profilesPath(dataDir), out); err != nil {
		return nil, err
	}
	return out, nil
}
