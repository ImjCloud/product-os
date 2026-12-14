import { BadRequestException } from '@nestjs/common';
import { carryOpportunityContacts, opportunityContacts, replaceOpportunityContacts } from './opportunity-contacts';

const scope={organisationId:'tenant',clientId:'client',opportunityId:'opportunity'};
function fixture() {
  return {
    clientDirectoryContact: {
      findUnique: jest.fn().mockResolvedValue({id:'existing'}),
      upsert: jest.fn().mockResolvedValue({id:'new'}),
    },
    clientOpportunityContact: { deleteMany: jest.fn(), createMany:jest.fn() },
    stakeholder: { createMany:jest.fn() },
  };
}
describe('opportunity stakeholder handoff',()=>{
 it('normalizes a new email and reuses a saved contact only in the same client and tenant',async()=>{
   const tx=fixture();
   await replaceOpportunityContacts(tx as any,scope,opportunityContacts.parse([
     {contactId:'existing',role:'Client Sponsor'},{name:' Mira Test ',email:' MIRA@EXAMPLE.TEST ',role:'Delivery Lead'},
   ]));
   expect(tx.clientDirectoryContact.findUnique).toHaveBeenCalledWith({where:{organisationId_clientId_id:{organisationId:'tenant',clientId:'client',id:'existing'}},select:{id:true}});
   expect(tx.clientDirectoryContact.upsert).toHaveBeenCalledWith(expect.objectContaining({
     where:{organisationId_clientId_email:{organisationId:'tenant',clientId:'client',email:'mira@example.test'}},
     create:{organisationId:'tenant',clientId:'client',email:'mira@example.test',name:'Mira Test'},
   }));
   expect(tx.clientOpportunityContact.createMany).toHaveBeenCalledWith({data:[
     {...scope,contactId:'existing',role:'Client Sponsor'},{...scope,contactId:'new',role:'Delivery Lead'},
   ]});
 });
 it('rejects a contact from another client before clearing existing links',async()=>{
   const tx=fixture();tx.clientDirectoryContact.findUnique.mockResolvedValue(null);
   await expect(replaceOpportunityContacts(tx as any,scope,[{contactId:'other-client',role:'Sponsor'}])).rejects.toBeInstanceOf(BadRequestException);
   expect(tx.clientOpportunityContact.deleteMany).not.toHaveBeenCalled();
 });
 it('rejects duplicate contact IDs without writing duplicate links',async()=>{
   const tx=fixture(); tx.clientDirectoryContact.upsert.mockResolvedValue({id:'existing'});
   await expect(replaceOpportunityContacts(tx as any,scope,[
     {contactId:'existing',role:'Sponsor'}, {name:'Mira Test',email:'mira@example.test',role:'Approver'},
   ])).rejects.toThrow('already listed');
   expect(tx.clientOpportunityContact.createMany).not.toHaveBeenCalled();
 });
 it('only clears links on the selected opportunity when the last stakeholder is removed',async()=>{
   const tx=fixture();
   await replaceOpportunityContacts(tx as any,scope,[]);
   expect(tx.clientOpportunityContact.deleteMany).toHaveBeenCalledWith({where:scope});
   expect(tx.clientOpportunityContact.createMany).not.toHaveBeenCalled();
 });
 it('creates a linked project register row with its opportunity role and leaves duplicates unchanged',async()=>{
   const tx=fixture();
   await carryOpportunityContacts(tx as any,scope,'project','Client Company',[{role:'Sponsor',contact:{id:'existing',name:'Mira Test'}}]);
   expect(tx.stakeholder.createMany).toHaveBeenCalledWith({data:[{organisationId:'tenant',productId:'project',name:'Mira Test',role:'Sponsor',organisationName:'Client Company',clientContactId:'existing'}],skipDuplicates:true});
 });
});
