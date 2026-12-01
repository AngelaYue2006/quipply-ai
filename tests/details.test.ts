import { describe, expect, it } from 'vitest';
import { extractDetails, extractRequirements, extractSalary } from '../src/jobs/details';
import { buildApp } from '../src/server/app';
import { TOKEN_HEADER } from '../src/server/security';
import { TEST_TOKEN, testConfig, testDb } from './helpers';

describe('pay range', () => {
  it('reads common formats and normalises the unit', () => {
    expect(extractSalary('The hourly pay range is $27—$34 USD.')).toBe('$27–34/hr');
    expect(extractSalary('Pay: $17.00/hour')).toBe('$17/hr');
    expect(extractSalary('Salary Range: $40,500.00 - $80,000.00 Pay Type: Salaried')).toBe('$40,500–80,000/yr');
    expect(extractSalary('Compensation: $85k to $110k per year')).toBe('$85,000–110,000/yr');
    expect(extractSalary('This role pays CAD 25.50 per hour.')).toBe('CA$25.50/hr');
    expect(extractSalary('Interns earn $45 an hour.')).toBe('$45/hr');
  });

  it('ignores money that is not pay', () => {
    expect(extractSalary('We raised $40 million last year.')).toBeNull();
    expect(extractSalary('Includes a $500 learning budget.')).toBeNull();
    expect(extractSalary('No numbers here.')).toBeNull();
  });
});

describe('key requirements', () => {
  it('takes bullets under a requirements heading, required before preferred', () => {
    const text = [
      'About the role',
      'You will build things.',
      'Preferred Qualifications:',
      '- Rust',
      'Minimum Qualifications:',
      '- Pursuing a BS in Computer Science',
      '* Python or Java',
      '- Git',
      '- SQL',
      '- Docker',
      'Benefits',
      '- Free lunch',
    ].join('\n');
    expect(extractRequirements(text)).toEqual(['Pursuing a BS in Computer Science', 'Python or Java', 'Git', 'SQL']);
  });

  it('reads plain paragraphs when the list has no bullet markers, and stops at the next heading', () => {
    const text = ['What you need:', '', 'Currently pursuing a degree in Statistics.', '', 'Comfortable with SQL and spreadsheets.', '', 'Benefits', '', 'Paid time off.'].join('\n');
    expect(extractRequirements(text)).toEqual(['Currently pursuing a degree in Statistics.', 'Comfortable with SQL and spreadsheets.']);
  });

  it('returns nothing without a description or a recognisable section', () => {
    expect(extractDetails(null)).toEqual({ salary: null, requirements: [] });
    expect(extractRequirements('A single long paragraph about the company and the team with no headings at all.')).toEqual([]);
  });
});

describe('GET /api/apply/overview', () => {
  it('reports no active run, no recent runs and no open questions on a fresh install', async () => {
    const app = await buildApp({ db: testDb(), cfg: testConfig() });
    const res = await app.inject({ method: 'GET', url: '/api/apply/overview', headers: { host: '127.0.0.1:4317', [TOKEN_HEADER]: TEST_TOKEN } });
    expect(res.statusCode).toBe(200);
    expect(res.json()).toEqual({ active: null, recent: [], openQuestions: [], suggestions: false });
  });
});
