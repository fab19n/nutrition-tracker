import { matchRoutes } from 'react-router';
import { PATHS } from '@/app/paths';
import { routes } from '@/app/routes';
import { renderPots } from './testRouter';
import NewPotRedirect from './NewPotRedirect';

describe('the old New pot address', () => {
  it('leads to cooking a meal, in place of itself', async () => {
    const router = renderPots('/more', PATHS.potNew);
    await expect.poll(() => router.state.location.pathname).toBe(PATHS.cookNew);
    expect(router.state.location.search).toBe('');
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('says there is nothing behind when it was the first address opened', async () => {
    const direct = renderPots(PATHS.potNew);
    await expect.poll(() => direct.state.location.pathname).toBe(PATHS.cookNew);
    expect(direct.state.location.state).toEqual({ noBack: true });
  });

  it('keeps ?recipe= for Cook again', async () => {
    const router = renderPots('/more/pots/new?recipe=pot%201');
    await expect.poll(() => router.state.location.pathname).toBe(PATHS.cookNew);
    expect(router.state.location.search).toBe('?recipe=pot%201');
  });

  it("is what the app's route table has there", () => {
    const element = matchRoutes(routes, PATHS.potNew)?.at(-1)?.route.element as { type?: unknown } | undefined;
    expect(element?.type).toBe(NewPotRedirect);
  });
});
