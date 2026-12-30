import { type Page, type Locator, expect } from '@playwright/test';

export class DashboardPage {
  readonly heading: Locator;
  readonly availableTestsHeading: Locator;

  constructor(private page: Page) {
    this.heading = page.getByRole('heading', { name: /^Hello,/ });
    this.availableTestsHeading = page.getByRole('heading', { name: 'Recommended Next Tests' });
  }

  async goto() {
    await this.page.goto('/dashboard');
  }

  async startTest(testName: string) {
    // Find the test card containing the test name and click its "View Instructions" button
    const testCard = this.page.getByTestId('test-card').filter({ hasText: testName });
    await testCard.getByRole('link', { name: 'View Instructions' }).click();
  }

  async viewResult(testName: string) {
    const testCard = this.page.getByTestId('test-card').filter({ hasText: testName });
    await testCard.getByRole('link', { name: 'View Result' }).click();
  }
}
