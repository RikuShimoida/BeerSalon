import { clearRateLimits } from "./helpers/rate-limit";

export default async function globalSetup(): Promise<void> {
	await clearRateLimits();
}
