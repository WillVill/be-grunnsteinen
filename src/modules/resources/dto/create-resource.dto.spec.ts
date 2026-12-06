import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { CreateResourceDto } from './create-resource.dto';

describe('CreateResourceDto opening hours', () => {
  const base = {
    name: 'Selskapslokalet',
    type: 'selskapslokale',
    pricePerDay: 0,
    buildingId: '507f1f77bcf86cd799439011',
  };

  const errorsFor = async (extra: Record<string, unknown>) => {
    const dto = plainToInstance(CreateResourceDto, { ...base, ...extra });
    const errors = await validate(dto, { whitelist: true, forbidNonWhitelisted: true });
    return errors.map((e) => e.property);
  };

  it('accepts approval and opening hours on create', async () => {
    expect(
      await errorsFor({ requiresApproval: true, availableTimeStart: '08:00', availableTimeEnd: '22:00' }),
    ).toEqual([]);
  });

  it.each(['8:00', '24:00', '08:60', 'kl 8'])('rejects a malformed time: %s', async (time) => {
    expect(await errorsFor({ availableTimeStart: time })).toEqual(['availableTimeStart']);
  });
});
