import CompanyEntry from '@/components/CompanyEntry';

export const metadata = { title: 'Company access status | Product OS', referrer: 'no-referrer' };

export default async function CompanyRequestPage({ params }: { params: Promise<{ organisationId: string }> }) {
  return <CompanyEntry requestOrganisationId={(await params).organisationId} />;
}
