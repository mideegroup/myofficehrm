import { api } from "./api";

async function apiData<T>(
  path: string,
  options?: Parameters<typeof api>[1],
): Promise<T> {
  return (await api<T>(path, options)).data;
}

export interface ListPage<T> {
  items: T[];
  nextCursor: string | null;
  total?: number;
}

export interface EmployeeDto {
  id: string;
  employeeNumber: string;
  status: "active" | "inactive" | "terminated";
  userId: string | null;
  firstName: string;
  middleName: string | null;
  lastName: string;
  preferredName: string | null;
  workEmail: string | null;
  phone: string | null;
  personalEmail: string | null;
  dateOfBirth: string | null;
  legalEntityId: string | null;
  departmentId?: string | null;
  positionId?: string | null;
  locationId?: string | null;
  managerId?: string | null;
  workScheduleId?: string | null;
  holidayCalendarId?: string | null;
  customFields?: Record<string, unknown>;
}

export interface EmploymentDto {
  id: string;
  employeeId: string;
  status: string;
  jobTitle: string | null;
  departmentId: string | null;
  locationId: string | null;
  managerId: string | null;
  gradeId: string | null;
  costCenterId: string | null;
  employmentType: string | null;
  employmentBasis: string | null;
  startDate: string;
  probationEndDate: string | null;
  confirmationDate: string | null;
  endDate: string | null;
  version?: number;
}

export interface AddressDto {
  id: string;
  type: "home" | "mailing";
  line1: string | null;
  line2: string | null;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  country: string | null;
}

export const employeesApi = {
  list(params?: { q?: string; limit?: number; cursor?: string }) {
    const search = new URLSearchParams();
    if (params?.q !== undefined && params.q !== "") search.set("q", params.q);
    if (params?.limit !== undefined) search.set("limit", String(params.limit));
    if (params?.cursor !== undefined) search.set("cursor", params.cursor);
    const suffix = search.size === 0 ? "" : `?${search.toString()}`;
    return apiData<ListPage<EmployeeDto>>(`/employees${suffix}`);
  },
  get(id: string) {
    return apiData<EmployeeDto>(`/employees/${id}`);
  },
  patch(id: string, body: Record<string, unknown>, idempotencyKey?: string) {
    return apiData<EmployeeDto>(`/employees/${id}`, {
      method: "PATCH",
      body,
      ...(idempotencyKey === undefined ? {} : { idempotencyKey }),
    });
  },
  listEmployments(id: string) {
    return apiData<{ items: EmploymentDto[] }>(`/employees/${id}/employments`);
  },
  listAddresses(id: string) {
    return apiData<{ items: AddressDto[] }>(`/employees/${id}/addresses`);
  },
  upsertAddress(
    id: string,
    type: "home" | "mailing",
    body: Record<string, unknown>,
  ) {
    return apiData<AddressDto>(`/employees/${id}/addresses/${type}`, {
      method: "PUT",
      body,
    });
  },
};
