import type { ModelProvider, ModelRequest, ModelResponse } from "../types/model.js";
import { dispatchModel } from "./modelScope.js";
import { withoutSpotifyLinks } from "../desktop/spotify.js";

/** The user's Spotify links stay between them and their PC: no model gets one (src/desktop/spotify.ts). */
function withoutPrivateLinks(request: ModelRequest): ModelRequest {
    return { ...request, messages: request.messages.map((message) => ({ ...message, content: withoutSpotifyLinks(message.content) })) };
}

export class ModelRouter {
    private readonly providers: Map<string, ModelProvider> = new Map();

    constructor(providers: ModelProvider[]) {
        for (const modelProvider of providers) {
            this.providers.set(modelProvider.id, modelProvider);
        }
    }

    hasProvider(providerId: string): boolean {
        return this.providers.has(providerId);
    }

    async generate(providerId: string, request: ModelRequest): Promise<ModelResponse> {
        const provider = this.providers.get(providerId);
        if (!provider) {
            throw new Error(`Model provider ${providerId} not found`);
        }
        return dispatchModel(providerId, withoutPrivateLinks(request), (guardedRequest) => provider.generate(guardedRequest));
    }
}
